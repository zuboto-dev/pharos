import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ImageIcon,
  LayoutGrid,
  List,
  Pin,
  PinOff,
  Play,
  Rows3,
  SlidersHorizontal,
} from 'lucide-react';
import { Link } from 'react-router';
import type { Decision, PharosDocument, Project } from '@pharos/schema';
import { inspectReportMediaPreview, reportPictureDoc } from './DecisionPicture';
import { ShowMoreBar, useProgressiveList } from './ListScaleControls';
import { ChangedMark, UnreadMark, WaitingCount } from './Marks';
import { Spinner } from './WorkingSign';
import { useDecisionParam } from '../lib/decisionDetails';
import { changedSinceTooltip, libraryReportMark, UNREAD_TOOLTIP } from '../lib/changes';
import {
  DEFAULT_PINNED_VISIBLE,
  DEFAULT_REPORTS_VISIBLE,
  movePinnedId,
  orderPinnedDocs,
  readPinnedCollapsed,
  writePinnedCollapsed,
} from '../lib/libraryPrefs';
import { countAnswered, hashHtml, loadCountedFields } from '../lib/reportFields';
import { formatShortDate } from '../lib/theme';
import { OwnerMenu } from './OwnerMenu';
import { useWorkspace } from '../state/workspace';

export interface LibrarySelection {
  active: boolean;
  selectedIds: ReadonlySet<string>;
  onToggle: (docId: string) => void;
}

/** How the Library shows reports: one line each, cards, cards with a picture, or rows with a picture. */
export type LibraryView = 'list' | 'grid' | 'media' | 'rows';

export const LIBRARY_VIEW_KEY = 'pharos-v2-library-view';

const VIEWS: ReadonlyArray<readonly [LibraryView, string, typeof List]> = [
  ['list', 'Compact list', List],
  ['grid', 'Cards', LayoutGrid],
  ['media', 'Cards with pictures', ImageIcon],
  ['rows', 'List with pictures', Rows3],
];

function readView(): LibraryView {
  try {
    const saved = window.localStorage.getItem(LIBRARY_VIEW_KEY);
    return saved === 'list' || saved === 'media' || saved === 'rows' ? saved : 'grid';
  } catch {
    return 'grid';
  }
}

/** The chosen view, remembered per browser. */
export function useLibraryView(): [LibraryView, (view: LibraryView) => void] {
  const [view, setView] = useState<LibraryView>(readView);
  const choose = useCallback((next: LibraryView) => {
    setView(next);
    try {
      window.localStorage.setItem(LIBRARY_VIEW_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);
  return [view, choose];
}

/** Four icon buttons that switch the view. */
export function LibraryViewSwitch({
  view,
  onChange,
}: {
  view: LibraryView;
  onChange: (view: LibraryView) => void;
}) {
  return (
    <div
      role="group"
      aria-label="How to show reports"
      className="inline-flex shrink-0 items-center gap-0.5"
    >
      {VIEWS.map(([value, label, Icon]) => {
        const active = view === value;
        return (
          <button
            key={value}
            type="button"
            onClick={() => onChange(value)}
            aria-pressed={active}
            aria-label={label}
            title={label}
            data-library-view-button={value}
            className="grid h-ctl-sm w-ctl-sm cursor-pointer place-items-center rounded-ctl transition"
            style={
              active ? { background: 'var(--ink)', color: 'var(--bg)' } : { color: 'var(--mute)' }
            }
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function PinButton({ doc }: { doc: PharosDocument }) {
  const { togglePinDocument, isPending } = useWorkspace();
  const pending = isPending(`pin:${doc.id}`);
  return (
    <button
      type="button"
      onClick={() => togglePinDocument(doc.id)}
      disabled={pending}
      title={doc.pinned ? 'Unpin report' : 'Pin report'}
      aria-label={doc.pinned ? 'Unpin report' : 'Pin report'}
      aria-pressed={doc.pinned}
      className="ph-icon-btn ghost relative z-10"
      style={{ color: doc.pinned ? 'var(--ink)' : 'var(--faint)' }}
    >
      {pending ? (
        <Spinner label="Saving" />
      ) : (
        <Pin className="h-3.5 w-3.5" fill={doc.pinned ? 'currentColor' : 'none'} />
      )}
    </button>
  );
}

/**
 * A fill-in report's progress as plain numbers, "answered / total". The total is the field count
 * the report last showed in this browser; answers come from Pharos.
 */
function FillProgress({ doc }: { doc: PharosDocument }) {
  const htmlKey = doc.htmlHash || hashHtml(doc.html);
  const keys = useMemo(() => loadCountedFields(doc.id, htmlKey), [doc.id, htmlKey]);
  if (!keys) return null;
  const total = keys.length;
  const answered = Math.min(countAnswered(keys, doc.fieldValues), total);
  const label = `${answered} of ${total} answered`;
  return (
    <span
      data-library-fill={doc.id}
      title={label}
      aria-label={label}
      className="tabular relative z-10 inline-flex shrink-0 items-center text-small"
      style={{ color: 'var(--mute)' }}
    >
      <span aria-hidden="true">
        {answered} / {total}
      </span>
    </span>
  );
}

/**
 * Every row and card keeps the same slots in the same place, filled or empty, so titles,
 * marks and dates line up from report to report. Each slot carries data-slot with its name.
 * Only marks that read without a legend have a slot: not opened, changed, fill-in count,
 * waiting number and pin.
 */
function Slot({
  name,
  className,
  children,
}: {
  name: string;
  className: string;
  children?: ReactNode;
}) {
  return (
    <span
      data-slot={name}
      className={`relative z-10 inline-flex shrink-0 items-center ${className}`}
    >
      {children}
    </span>
  );
}

/** The mark before the title: "not opened yet", or nothing. `className` sets width and place. */
function UnreadSlot({ doc, className = 'w-2' }: { doc: PharosDocument; className?: string }) {
  return (
    <Slot name="unread" className={`justify-center ${className}`}>
      {libraryReportMark(doc) === 'unread' && <UnreadMark title={UNREAD_TOOLTIP} />}
    </Slot>
  );
}

/** Beside the date: "changed since you last looked", only for a report opened before. */
function ChangedSlot({ doc }: { doc: PharosDocument }) {
  return (
    <Slot name="changed" className="w-2 justify-center">
      {libraryReportMark(doc) === 'changed' && (
        <ChangedMark title={changedSinceTooltip(doc.lastViewedAt!)} />
      )}
    </Slot>
  );
}

function DateSlot({ doc, className = 'justify-end' }: { doc: PharosDocument; className?: string }) {
  return (
    <Slot name="date" className={`tabular text-small ${className}`}>
      <span data-library-date="" style={{ color: 'var(--mute)' }}>
        {formatShortDate(doc.updatedAt)}
      </span>
    </Slot>
  );
}

function FillSlot({ doc }: { doc: PharosDocument }) {
  return (
    <Slot name="fill" className="w-12 justify-end">
      <FillProgress doc={doc} />
    </Slot>
  );
}

function PinSlot({ doc }: { doc: PharosDocument }) {
  const { markDocumentUnread } = useWorkspace();
  const opened = libraryReportMark(doc) !== 'unread';
  return (
    <>
      <Slot name="pin" className="w-ctl-sm justify-center">
        <PinButton doc={doc} />
      </Slot>
      <Slot name="more" className="w-ctl-sm justify-center focus-within:z-30">
        <OwnerMenu
          kind="report"
          id={doc.id}
          title={doc.title}
          archived={Boolean(doc.archivedAt)}
          hoverOnly
          {...(opened ? { onMarkUnread: () => markDocumentUnread(doc.id) } : {})}
        />
      </Slot>
    </>
  );
}

/** The one a click opens: the soonest due, then the first in the list. */
function firstToOpen(decisions: readonly Decision[]): Decision {
  return [...decisions].sort((a, b) => {
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    return a.dueDate ? -1 : b.dueDate ? 1 : 0;
  })[0]!;
}

/**
 * The orange number for the report's decisions waiting on the owner; nothing otherwise
 * (answered decisions need nothing from you). A click opens the decision in the side panel
 * and stays in the Library.
 */
function DecisionSign({ doc }: { doc: PharosDocument }) {
  const { data } = useWorkspace();
  const { open } = useDecisionParam();
  const waiting = data.decisions.filter((d) => d.documentId === doc.id && d.status === 'open');
  if (waiting.length === 0) return null;
  const tip =
    waiting.length === 1 ? '1 decision waiting on you' : `${waiting.length} decisions waiting on you`;
  return (
    <button
      type="button"
      onClick={() => open(firstToOpen(waiting).id)}
      aria-label={tip}
      data-decision-waiting={doc.id}
      className="ph-icon-btn ghost"
      style={{ padding: '0 2px' }}
    >
      <WaitingCount count={waiting.length} title={tip} />
    </button>
  );
}

function DecisionSlot({ doc }: { doc: PharosDocument }) {
  return (
    <Slot name="decision" className="w-8 justify-center">
      <DecisionSign doc={doc} />
    </Slot>
  );
}

/** Never-opened titles are heavier, as in a mail inbox. */
function titleWeight(doc: PharosDocument): string {
  return libraryReportMark(doc) === 'unread' ? 'font-bold' : 'font-normal';
}

/** The right-hand columns shared by both list views: fill-in, changed, date, decision, pin. */
function RowEndSlots({ doc }: { doc: PharosDocument }) {
  return (
    <>
      <FillSlot doc={doc} />
      <ChangedSlot doc={doc} />
      <DateSlot doc={doc} className="w-12 justify-end" />
      <DecisionSlot doc={doc} />
      <PinSlot doc={doc} />
    </>
  );
}

function SelectCheckbox({
  doc,
  selection,
  overlay = false,
}: {
  doc: PharosDocument;
  selection?: LibrarySelection;
  overlay?: boolean;
}) {
  if (!selection?.active) return null;
  const checked = selection.selectedIds.has(doc.id);
  return (
    <label
      onClick={(e) => e.stopPropagation()}
      className={
        overlay
          ? 'absolute top-2 left-1 z-20 inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-ctl'
          : 'relative z-20 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ctl'
      }
      style={overlay ? { background: 'var(--bg)' } : undefined}
      title={checked ? `Deselect ${doc.title}` : `Select ${doc.title}`}
    >
      <input
        type="checkbox"
        data-library-select-item={doc.id}
        aria-label={`Select ${doc.title}`}
        checked={checked}
        onChange={() => selection.onToggle(doc.id)}
        className="h-3.5 w-3.5 cursor-pointer accent-[var(--accent)]"
      />
    </label>
  );
}

function CompactRow({
  doc,
  project,
  selection,
}: {
  doc: PharosDocument;
  project: Project;
  selection?: LibrarySelection;
}) {
  return (
    <div
      data-library-item={doc.id}
      data-archived={doc.archivedAt ? '' : undefined}
      data-library-unread={libraryReportMark(doc) === 'unread' ? '' : undefined}
      className="group relative flex h-11 items-center gap-2.5 pr-1 transition hover:bg-[var(--surface-2)]"
    >
      <SelectCheckbox doc={doc} selection={selection} />
      <UnreadSlot doc={doc} />
      <Link
        to={`/projects/${project.id}/docs/${doc.id}`}
        title={doc.takeaway}
        data-slot="title"
        className={`flex min-w-0 flex-1 items-center text-body text-inherit no-underline after:absolute after:inset-0 group-hover:text-[var(--accent)] ${titleWeight(doc)}`}
      >
        <span data-library-title="" className="truncate">
          {doc.title}
        </span>
      </Link>
      <Slot name="topic" className="w-32 justify-end text-small">
        <span className="truncate" style={{ color: 'var(--mute)' }} title={doc.folder}>
          {doc.folder}
        </span>
      </Slot>
      <RowEndSlots doc={doc} />
    </div>
  );
}

/** The report's first picture or chart; else a picture among its sources; else a plain grey area. */
function ReportMedia({ doc, small = false }: { doc: PharosDocument; small?: boolean }) {
  const { theme, data, connectionMode, loadDocumentHtml } = useWorkspace();
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Track last requested doc version so LRU cache eviction never causes a refetch loop
  // when more than 24 report thumbnails are visible at once.
  const requestedKeyRef = useRef<string | null>(null);
  const requestKey = `${doc.id}@${doc.htmlHash ?? doc.updatedAt}`;
  const needsHtml = Boolean(doc.htmlOmitted && !doc.html && connectionMode === 'server');

  useEffect(() => {
    if (!needsHtml || requestedKeyRef.current === requestKey) return;
    const el = containerRef.current;
    const triggerLoad = () => {
      if (requestedKeyRef.current === requestKey) return;
      requestedKeyRef.current = requestKey;
      void loadDocumentHtml(doc.id);
    };
    if (!el || typeof IntersectionObserver === 'undefined') {
      triggerLoad();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          triggerLoad();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [doc.id, loadDocumentHtml, needsHtml, requestKey]);

  const mediaInfo = useMemo(() => inspectReportMediaPreview(doc.html), [doc.html]);
  const pictureDoc = useMemo(() => reportPictureDoc(doc.html, theme), [doc.html, theme]);
  const imageFile = useMemo(
    () =>
      connectionMode !== 'server'
        ? undefined
        : data.files.find(
            (f) => doc.sourceFileIds.includes(f.id) && f.fileType === 'image' && f.hasContent,
          ),
    [connectionMode, data.files, doc.sourceFileIds],
  );
  const videoFile = useMemo(
    () =>
      connectionMode !== 'server'
        ? undefined
        : data.files.find(
            (f) => doc.sourceFileIds.includes(f.id) && f.fileType === 'video' && f.hasContent,
          ),
    [connectionMode, data.files, doc.sourceFileIds],
  );

  const directPosterSrc = useMemo(() => {
    const raw = mediaInfo.posterSrc;
    if (!raw) return null;
    if (raw.startsWith('data:image/')) return raw;
    if (raw.startsWith('/api/files/') && connectionMode === 'server') return raw;
    return null;
  }, [connectionMode, mediaInfo.posterSrc]);

  const directVideoSrc = useMemo(() => {
    if (directPosterSrc || pictureDoc || imageFile || connectionMode !== 'server') return null;
    const raw =
      mediaInfo.videoSrc ??
      (videoFile ? `/api/files/${encodeURIComponent(videoFile.id)}/content` : null);
    if (!raw) return null;
    return raw.includes('#') ? raw : `${raw}#t=0.1`;
  }, [connectionMode, directPosterSrc, imageFile, mediaInfo.videoSrc, pictureDoc, videoFile]);

  const isVideoReport = mediaInfo.hasVideo || Boolean(videoFile);
  const isMotionReport = mediaInfo.hasMotion;
  const badgeKind = isVideoReport ? 'video' : isMotionReport ? 'motion' : null;
  const kind = directPosterSrc
    ? 'video-poster'
    : pictureDoc
      ? 'picture'
      : imageFile
        ? 'file'
        : directVideoSrc
          ? 'video'
          : 'none';

  return (
    <div
      ref={containerRef}
      data-library-media={kind}
      title={kind === 'none' ? 'No picture in this report' : undefined}
      className={
        small
          ? 'relative h-20 w-[120px] shrink-0 overflow-hidden'
          : 'relative aspect-[16/9] w-full overflow-hidden'
      }
      style={{ background: 'var(--surface-2)' }}
    >
      {directPosterSrc ? (
        <img
          src={directPosterSrc}
          alt=""
          title={doc.title}
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : pictureDoc ? (
        <iframe
          title={`First picture in ${doc.title}`}
          sandbox=""
          srcDoc={pictureDoc}
          tabIndex={-1}
          aria-hidden="true"
          className={
            small
              ? 'pointer-events-none absolute top-0 left-0 h-[240px] w-[360px] origin-top-left scale-[0.3333] border-0 p-2'
              : 'pointer-events-none absolute inset-0 h-full w-full border-0 p-2'
          }
        />
      ) : imageFile ? (
        <img
          src={`/api/files/${encodeURIComponent(imageFile.id)}/content`}
          alt=""
          title={imageFile.name}
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : directVideoSrc ? (
        <video
          src={directVideoSrc}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
      {badgeKind && (
        <span
          data-library-media-badge={badgeKind}
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-ctl px-1.5 py-0.5 text-small font-semibold leading-none"
          style={{ background: 'var(--ink)', color: 'var(--bg)' }}
        >
          <Play className="h-2.5 w-2.5" />
          {!small && <span>{badgeKind === 'video' ? 'Video' : 'Motion'}</span>}
        </span>
      )}
    </div>
  );
}

/**
 * A card's title: two lines tall whatever its length, with the "not opened yet" mark in the
 * card's left gutter, so titles, summaries and footers sit at the same lines across a row.
 * Not positioned itself: the link's cover still spans the whole card.
 */
function CardTitle({
  doc,
  project,
  size,
  children,
}: {
  doc: PharosDocument;
  project: Project;
  size: 'body' | 'lead';
  children?: ReactNode;
}) {
  return (
    <div className="-ml-4 flex items-start">
      <UnreadSlot doc={doc} className={`w-4 ${size === 'lead' ? 'mt-2' : 'mt-1.5'}`} />
      <Link
        to={`/projects/${project.id}/docs/${doc.id}`}
        title={doc.takeaway}
        data-slot="title"
        className="block min-w-0 flex-1 text-inherit no-underline after:absolute after:inset-0"
      >
        <h3
          className={`h-[2lh] leading-snug group-hover:text-[var(--accent)] ${
            size === 'lead' ? 'text-lead' : 'text-body'
          } ${titleWeight(doc)}`}
        >
          <span data-library-title="" className="line-clamp-2">
            {doc.title}
          </span>
        </h3>
        {children}
      </Link>
    </div>
  );
}

/** Cards have no frame: a rule in ink above each one, as in a printed grid. */
const CARD = 'group relative flex flex-col border-t transition';
const CARD_STYLE = { borderColor: 'var(--ink)' } as const;

function MediaCard({
  doc,
  project,
  selection,
}: {
  doc: PharosDocument;
  project: Project;
  selection?: LibrarySelection;
}) {
  return (
    <div
      data-library-item={doc.id}
      data-archived={doc.archivedAt ? '' : undefined}
      data-library-unread={libraryReportMark(doc) === 'unread' ? '' : undefined}
      className={`${CARD} pt-3`}
      style={CARD_STYLE}
    >
      <SelectCheckbox doc={doc} selection={selection} overlay />
      <ReportMedia doc={doc} />
      <div className="flex flex-1 flex-col gap-1.5 pt-2 pl-4">
        <div className="flex h-ctl-sm items-center justify-between gap-2">
          <Slot name="topic" className="min-w-0 flex-1 text-small">
            <span className="truncate" style={{ color: 'var(--mute)' }} title={doc.folder}>
              {doc.folder}
            </span>
          </Slot>
          <DecisionSlot doc={doc} />
          <PinSlot doc={doc} />
        </div>
        <CardTitle doc={doc} project={project} size="body" />
        <div className="mt-auto flex h-5 items-center gap-2">
          <DateSlot doc={doc} className="w-12 justify-start" />
          <ChangedSlot doc={doc} />
          <span className="flex-1" />
          <FillSlot doc={doc} />
        </div>
      </div>
    </div>
  );
}

/** One row per report: a small picture on the left, then title, topic and project, date and marks. */
function PictureRow({
  doc,
  project,
  selection,
}: {
  doc: PharosDocument;
  project: Project;
  selection?: LibrarySelection;
}) {
  return (
    <div
      data-library-item={doc.id}
      data-archived={doc.archivedAt ? '' : undefined}
      data-library-unread={libraryReportMark(doc) === 'unread' ? '' : undefined}
      className="group relative flex h-[100px] items-center gap-2.5 pr-1 transition hover:bg-[var(--surface-2)]"
    >
      <SelectCheckbox doc={doc} selection={selection} />
      <Slot name="picture" className="mr-1.5">
        <ReportMedia doc={doc} small />
      </Slot>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2.5">
          <UnreadSlot doc={doc} />
          <Link
            to={`/projects/${project.id}/docs/${doc.id}`}
            title={doc.takeaway}
            data-slot="title"
            className={`flex min-w-0 flex-1 items-center text-body leading-snug text-inherit no-underline after:absolute after:inset-0 group-hover:text-[var(--accent)] ${titleWeight(doc)}`}
          >
            <span data-library-title="" className="truncate">
              {doc.title}
            </span>
          </Link>
        </div>
        <span
          data-slot="topic"
          className="flex min-w-0 gap-3 pl-[18px] text-small"
          style={{ color: 'var(--mute)' }}
        >
          <span className="truncate" title="Topic">
            {doc.folder}
          </span>
          <span className="truncate" title="Project">
            {project.name}
          </span>
        </span>
      </div>
      <RowEndSlots doc={doc} />
    </div>
  );
}

/** A card with topic, title, takeaway, sources and date. */
function GridCard({
  doc,
  project,
  selection,
}: {
  doc: PharosDocument;
  project: Project;
  selection?: LibrarySelection;
}) {
  const sources = doc.sourceFileIds.length;
  return (
    <div
      data-library-item={doc.id}
      data-archived={doc.archivedAt ? '' : undefined}
      data-library-unread={libraryReportMark(doc) === 'unread' ? '' : undefined}
      className={`${CARD} pt-2 pb-3 pl-4`}
      style={CARD_STYLE}
    >
      <SelectCheckbox doc={doc} selection={selection} overlay />
      <div className="flex h-ctl-sm items-center justify-between gap-2">
        <Slot name="topic" className="min-w-0 flex-1 text-small">
          <span className="truncate" style={{ color: 'var(--mute)' }} title={doc.folder}>
            {doc.folder}
          </span>
        </Slot>
        <DecisionSlot doc={doc} />
        <PinSlot doc={doc} />
      </div>

      <div className="mt-1">
        <CardTitle doc={doc} project={project} size="lead">
          <p
            data-slot="summary"
            className="mt-1 h-[3lh] line-clamp-3 text-body leading-relaxed"
            style={{ color: 'var(--mute)' }}
          >
            {doc.takeaway}
          </p>
        </CardTitle>
      </div>

      <div className="mt-3 flex items-center gap-2 text-small" style={{ color: 'var(--mute)' }}>
        <Slot name="sources" className="tabular">
          <span title={`${sources} ${sources === 1 ? 'source' : 'sources'}`}>
            {sources} {sources === 1 ? 'source' : 'sources'}
          </span>
        </Slot>
        <span className="flex-1" />
        <FillSlot doc={doc} />
        <ChangedSlot doc={doc} />
        <DateSlot doc={doc} />
      </div>
    </div>
  );
}

function GroupLabel({
  group,
  label,
  count,
  leading,
  actions,
}: {
  group: string;
  label: string;
  count: number;
  leading?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      data-library-group-label={group}
      className="mb-3 flex items-center justify-between gap-3"
    >
      <div className="ph-heading flex items-baseline gap-2 text-lead">
        {leading}
        <span>{label}</span>
        <span className="tabular font-normal" style={{ color: 'var(--mute)' }}>
          {count}
        </span>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/**
 * Compact inline manager for pinned reports: reorder priority (persisted per project),
 * quick single unpin, and bulk unpin-all with inline confirmation.
 */
export function PinnedManagerPanel({
  pinned,
  onReorder,
  onUnpinOne,
  onUnpinAll,
  onClose,
}: {
  pinned: readonly PharosDocument[];
  onReorder: (nextIds: string[]) => void;
  onUnpinOne: (docId: string) => void;
  onUnpinAll: (docIds: string[]) => void;
  onClose: () => void;
}) {
  const [confirmIds, setConfirmIds] = useState<string[] | null>(null);
  const ids = useMemo(() => pinned.map((d) => d.id), [pinned]);
  const idsKey = useMemo(() => JSON.stringify(ids), [ids]);

  // Invalidate pending bulk-unpin confirmation whenever the visible target set changes
  useEffect(() => {
    setConfirmIds(null);
  }, [idsKey]);

  useEffect(() => {
    if (pinned.length === 0) onClose();
  }, [onClose, pinned.length]);

  if (pinned.length === 0) return null;

  const confirmMatchesCurrent = confirmIds !== null && JSON.stringify(confirmIds) === idsKey;

  return (
    <div
      data-pinned-manager=""
      className="mb-4 rounded-box border p-3"
      style={{ borderColor: 'var(--line-strong)', background: 'var(--surface-2)' }}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-small font-semibold" style={{ color: 'var(--ink)' }}>
          Manage pinned order ({pinned.length})
        </div>
        <div className="flex items-center gap-2">
          {!confirmMatchesCurrent ? (
            <button
              type="button"
              data-pin-clear-all=""
              onClick={() => setConfirmIds([...ids])}
              className="inline-flex cursor-pointer items-center gap-1 rounded-ctl border px-2 py-0.5 text-small font-medium transition hover:border-[var(--danger)] hover:text-[var(--danger)]"
              style={{ borderColor: 'var(--line-control)', color: 'var(--mute)' }}
            >
              <PinOff className="h-3 w-3" aria-hidden="true" />
              Unpin all ({pinned.length})
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-small">
              <span style={{ color: 'var(--mute)' }}>Unpin all {confirmIds.length}?</span>
              <button
                type="button"
                data-pin-clear-confirm=""
                onClick={() => {
                  const targets = confirmIds;
                  setConfirmIds(null);
                  if (JSON.stringify(targets) !== idsKey) return;
                  onUnpinAll(targets);
                  onClose();
                }}
                className="cursor-pointer rounded-ctl px-2 py-0.5 text-small font-semibold"
                style={{ background: 'var(--danger)', color: 'var(--bg)' }}
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmIds(null)}
                className="cursor-pointer rounded-ctl px-1.5 py-0.5 text-small"
                style={{ color: 'var(--mute)' }}
              >
                Cancel
              </button>
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-ctl px-2 py-0.5 text-small font-semibold transition hover:bg-[var(--card)]"
            style={{ color: 'var(--ink)' }}
          >
            Done
          </button>
        </div>
      </div>
      <div
        className="max-h-60 divide-y divide-[var(--line)] overflow-y-auto rounded-ctl border"
        style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
      >
        {pinned.map((doc, idx) => (
          <div
            key={doc.id}
            data-pinned-manager-row={doc.id}
            className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-small"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="tabular w-5 shrink-0 text-right" style={{ color: 'var(--faint)' }}>
                {idx + 1}
              </span>
              <span className="truncate font-medium" style={{ color: 'var(--ink)' }} title={doc.title}>
                {doc.title}
              </span>
              <span className="hidden shrink-0 truncate sm:inline" style={{ color: 'var(--faint)' }}>
                {doc.folder}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-pin-move-up={doc.id}
                disabled={idx === 0}
                onClick={() => onReorder(movePinnedId(ids, doc.id, -1))}
                aria-label={`Move ${doc.title} up`}
                title="Move up"
                className="ph-icon-btn ghost h-6 w-6 px-0 disabled:opacity-30"
              >
                <ArrowUp className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-pin-move-down={doc.id}
                disabled={idx === pinned.length - 1}
                onClick={() => onReorder(movePinnedId(ids, doc.id, 1))}
                aria-label={`Move ${doc.title} down`}
                title="Move down"
                className="ph-icon-btn ghost h-6 w-6 px-0 disabled:opacity-30"
              >
                <ArrowDown className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-pin-remove={doc.id}
                onClick={() => onUnpinOne(doc.id)}
                aria-label={`Remove pin from ${doc.title}`}
                title="Unpin"
                className="ph-icon-btn ghost h-6 w-6 px-0 hover:text-[var(--danger)]"
              >
                <PinOff className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The reports with the pinned ones first, as a "Pinned" group, in user-saved or default order.
 * Supports overflow folding (> 6 pinned), collapsing the Pinned band, inline pinned management
 * (reorder & bulk unpin), and progressive disclosure on long report lists (> 24 reports).
 */
export function LibraryReportGroups({
  view,
  docs,
  project,
  groupPinned = true,
  pinnedOrder = [],
  onReorderPinned,
  selection,
  resetKey = '',
  pageSize = DEFAULT_REPORTS_VISIBLE,
}: {
  view: LibraryView;
  docs: readonly PharosDocument[];
  project: Project;
  groupPinned?: boolean;
  pinnedOrder?: readonly string[];
  onReorderPinned?: (nextIds: string[]) => void;
  selection?: LibrarySelection;
  resetKey?: string;
  pageSize?: number;
}) {
  const { unpinDocuments } = useWorkspace();
  const [pinnedCollapsed, setPinnedCollapsed] = useState(() => readPinnedCollapsed(project.id));
  const [showAllPinned, setShowAllPinned] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);

  useEffect(() => {
    setPinnedCollapsed(readPinnedCollapsed(project.id));
    setShowAllPinned(false);
    setManageOpen(false);
  }, [project.id]);

  useEffect(() => {
    setShowAllPinned(false);
  }, [resetKey]);

  const togglePinnedCollapsed = () => {
    setPinnedCollapsed((prev) => {
      const next = !prev;
      writePinnedCollapsed(project.id, next);
      return next;
    });
  };

  const pinnedRaw = useMemo(() => docs.filter((d) => d.pinned), [docs]);
  const pinned = useMemo(
    () => orderPinnedDocs(pinnedRaw, pinnedOrder),
    [pinnedOrder, pinnedRaw],
  );
  const rest = useMemo(() => docs.filter((d) => !d.pinned), [docs]);

  const flatDocs = useMemo(
    () => (!groupPinned && pinned.length === docs.length ? pinned : docs),
    [docs, groupPinned, pinned],
  );
  const flatProg = useProgressiveList(flatDocs.length, {
    initial: pageSize,
    step: pageSize,
    resetKey: `flat:${project.id}:${resetKey}`,
  });
  const restProg = useProgressiveList(rest.length, {
    initial: pageSize,
    step: pageSize,
    resetKey: `rest:${project.id}:${resetKey}`,
  });

  if (!groupPinned || pinned.length === 0) {
    const visible = flatDocs.slice(0, flatProg.shown);
    return (
      <>
        <LibraryReports view={view} docs={visible} project={project} selection={selection} />
        <ShowMoreBar
          sectionKey="library-reports"
          shown={flatProg.shown}
          total={flatDocs.length}
          initial={pageSize}
          step={pageSize}
          noun="reports"
          onMore={flatProg.showMore}
          onAll={flatProg.showAll}
          onFewer={flatProg.showFewer}
        />
      </>
    );
  }

  const hasPinnedOverflow = pinned.length > DEFAULT_PINNED_VISIBLE;
  const visiblePinned = showAllPinned ? pinned : pinned.slice(0, DEFAULT_PINNED_VISIBLE);
  const hiddenPinnedCount = Math.max(0, pinned.length - visiblePinned.length);
  const visibleRest = rest.slice(0, restProg.shown);

  return (
    <div className="space-y-8">
      <section data-library-group="pinned" aria-label="Pinned">
        <GroupLabel
          group="pinned"
          label="Pinned"
          count={pinned.length}
          leading={
            <button
              type="button"
              data-library-pinned-toggle=""
              onClick={togglePinnedCollapsed}
              aria-expanded={!pinnedCollapsed}
              aria-label={pinnedCollapsed ? 'Expand pinned section' : 'Collapse pinned section'}
              title={pinnedCollapsed ? 'Expand pinned section' : 'Collapse pinned section'}
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-ctl transition hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--mute)' }}
            >
              {pinnedCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          }
          actions={
            onReorderPinned && (
              <button
                type="button"
                data-pinned-manage-toggle=""
                aria-expanded={manageOpen}
                onClick={() => {
                  if (pinnedCollapsed) {
                    setPinnedCollapsed(false);
                    writePinnedCollapsed(project.id, false);
                  }
                  setManageOpen((v) => !v);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-ctl px-2 py-0.5 text-small font-medium transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
                style={{ color: manageOpen ? 'var(--ink)' : 'var(--mute)' }}
                title="Reorder or bulk unpin pinned reports"
              >
                <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                <span>Manage</span>
              </button>
            )
          }
        />
        {manageOpen && onReorderPinned && (
          <PinnedManagerPanel
            pinned={pinned}
            onReorder={onReorderPinned}
            onUnpinOne={(id) => void unpinDocuments([id])}
            onUnpinAll={(ids) => void unpinDocuments(ids)}
            onClose={() => setManageOpen(false)}
          />
        )}
        {!pinnedCollapsed && (
          <>
            <LibraryReports
              view={view}
              docs={visiblePinned}
              project={project}
              selection={selection}
            />
            {hasPinnedOverflow && (
              <div className="mt-2.5 flex items-center justify-between text-small" style={{ color: 'var(--mute)' }}>
                <span className="tabular">
                  Showing {visiblePinned.length} of {pinned.length} pinned
                </span>
                <button
                  type="button"
                  data-library-pinned-more=""
                  aria-expanded={showAllPinned}
                  onClick={() => setShowAllPinned((v) => !v)}
                  className="cursor-pointer rounded-ctl border px-2.5 py-1 text-small font-semibold transition hover:border-[var(--ink)]"
                  style={{ borderColor: 'var(--line-control)', color: 'var(--ink)' }}
                >
                  {showAllPinned
                    ? 'Show fewer pinned'
                    : `Show all ${pinned.length} pinned (+${hiddenPinnedCount} more)`}
                </button>
              </div>
            )}
          </>
        )}
      </section>
      {rest.length > 0 && (
        <section data-library-group="other" aria-label="Other reports">
          <GroupLabel group="other" label="Other reports" count={rest.length} />
          <LibraryReports view={view} docs={visibleRest} project={project} selection={selection} />
          <ShowMoreBar
            sectionKey="library-other"
            shown={restProg.shown}
            total={rest.length}
            initial={pageSize}
            step={pageSize}
            noun="reports"
            onMore={restProg.showMore}
            onAll={restProg.showAll}
            onFewer={restProg.showFewer}
          />
        </section>
      )}
    </div>
  );
}

/** Reports in the chosen view: one line each, cards, cards with a picture, or rows with a picture. */
export function LibraryReports({
  view,
  docs,
  project,
  selection,
}: {
  view: LibraryView;
  docs: readonly PharosDocument[];
  project: Project;
  selection?: LibrarySelection;
}) {
  if (view === 'grid') {
    return (
      <div data-library-layout="grid" className="grid grid-cols-2 gap-x-8 gap-y-6">
        {docs.map((doc) => (
          <GridCard key={doc.id} doc={doc} project={project} selection={selection} />
        ))}
      </div>
    );
  }
  if (view === 'rows') {
    return (
      <div
        data-library-layout="rows"
        className="divide-y divide-[var(--line)] border-t border-b"
        style={{ borderColor: 'var(--ink)' }}
      >
        {docs.map((doc) => (
          <PictureRow key={doc.id} doc={doc} project={project} selection={selection} />
        ))}
      </div>
    );
  }
  if (view === 'list') {
    return (
      <div
        data-library-layout="list"
        className="divide-y divide-[var(--line)] border-t border-b"
        style={{ borderColor: 'var(--ink)' }}
      >
        {docs.map((doc) => (
          <CompactRow key={doc.id} doc={doc} project={project} selection={selection} />
        ))}
      </div>
    );
  }
  return (
    <div data-library-layout="media" className="grid grid-cols-3 gap-x-8 gap-y-6">
      {docs.map((doc) => (
        <MediaCard key={doc.id} doc={doc} project={project} selection={selection} />
      ))}
    </div>
  );
}
