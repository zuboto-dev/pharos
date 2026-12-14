import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowUpDown,
  Filter,
  ListChecks,
  PinOff,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { computeProjectFolders, daysBetween, type FileType } from '@pharos/schema';
import { DecisionDetailsDrawer } from '../components/DecisionDetails';
import { EmptyLine } from '../components/EmptyLine';
import {
  LibraryReportGroups,
  LibraryViewSwitch,
  PinnedManagerPanel,
  useLibraryView,
} from '../components/LibraryViews';
import { FileTypeIcon } from '../components/FilePreviewDrawer';
import { ShowMoreBar, useProgressiveList } from '../components/ListScaleControls';
import { TopicMenu } from '../components/OwnerMenu';
import { ProjectHeader } from '../components/ProjectHeader';
import { SourceChip } from '../components/SourceChip';
import { FilterMenu } from '../components/TaskList';
import { PAGE_COLUMN } from '../components/TopBar';
import { SourceLocation } from '../components/SourceLocation';
import { useDecisionParam } from '../lib/decisionDetails';
import {
  DEFAULT_REPORTS_VISIBLE,
  DEFAULT_SOURCES_VISIBLE,
  DEFAULT_TOPICS_VISIBLE,
  orderPinnedDocs,
  readPinnedOrder,
  sortLibraryDocs,
  writePinnedOrder,
  type LibrarySort,
} from '../lib/libraryPrefs';
import { certaintyMeta, formatShortDate } from '../lib/theme';
import { useOwnerActions } from '../state/ownerActions';
import { useWorkspace } from '../state/workspace';

type LibrarySection =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'folder'; name: string }
  | { type: 'files' };

const SORT_OPTIONS: ReadonlyArray<{ value: LibrarySort; label: string }> = [
  { value: 'default', label: 'Default order' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'unread', label: 'Unread first' },
];

const FILE_TYPE_LABELS: Record<FileType, string> = {
  pdf: 'PDF',
  image: 'Images',
  video: 'Video',
  audio: 'Audio',
  spreadsheet: 'Spreadsheets',
  document: 'Documents',
  note: 'Notes',
};

export function ReportsLibraryPage() {
  const { projectId } = useParams();
  const { data, today, getProject, openFilePreview, unpinDocuments } = useWorkspace();
  const { setArchivedMany } = useOwnerActions();
  const [searchParams] = useSearchParams();
  const initialSection = (): LibrarySection => ({ type: 'all' });

  // One filter system: the list on the left picks what is shown, the search box narrows it.
  const [section, setSection] = useState<LibrarySection>(initialSection);
  const [query, setQuery] = useState('');
  const [view, setView] = useLibraryView();
  const [sort, setSort] = useState<LibrarySort>('default');
  const [fileTypeFilter, setFileTypeFilter] = useState<string>('');
  const [showAllTopics, setShowAllTopics] = useState(false);
  // Archived reports are hidden unless the owner shows them
  const [showArchived, setShowArchived] = useState(false);
  // Lightweight bulk selection mode for archiving/unpinning accumulated reports
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  // Dedicated pinned-tab manager toggle + persisted per-project pin order
  const [pinnedTabManage, setPinnedTabManage] = useState(false);
  const [pinnedOrder, setPinnedOrder] = useState<string[]>(() =>
    projectId ? readPinnedOrder(projectId) : [],
  );
  const decisionPanel = useDecisionParam();
  // Opening or closing a decision's side panel keeps the chosen topic and the search
  const resetKey = useMemo(() => {
    const rest = new URLSearchParams(searchParams);
    rest.delete('decision');
    return rest.toString();
  }, [searchParams]);

  useEffect(() => {
    setSection(initialSection());
    setQuery('');
    setSort('default');
    setFileTypeFilter('');
    setShowAllTopics(false);
    setShowArchived(false);
    setSelectMode(false);
    setSelectedIds(new Set());
    setPinnedTabManage(false);
    setPinnedOrder(projectId ? readPinnedOrder(projectId) : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, resetKey]);

  const project = projectId ? getProject(projectId) : undefined;
  const allProjectDocs = useMemo(
    () => data.documents.filter((d) => d.projectId === projectId),
    [data.documents, projectId],
  );
  const allProjectPinnedIds = useMemo(
    () =>
      orderPinnedDocs(
        sortLibraryDocs(allProjectDocs.filter((d) => d.pinned), sort),
        pinnedOrder,
      ).map((d) => d.id),
    [allProjectDocs, pinnedOrder, sort],
  );

  const handleReorderPinned = useCallback(
    (reorderedSubsetIds: string[]) => {
      if (!projectId) return;
      // Preserve relative order of any pinned docs outside the active topic/search subset
      const subsetSet = new Set(reorderedSubsetIds);
      let cursor = 0;
      const merged = allProjectPinnedIds.map((id) =>
        subsetSet.has(id) ? (reorderedSubsetIds[cursor++] ?? id) : id,
      );
      for (; cursor < reorderedSubsetIds.length; cursor++) {
        merged.push(reorderedSubsetIds[cursor]!);
      }
      setPinnedOrder(merged);
      writePinnedOrder(projectId, merged);
    },
    [allProjectPinnedIds, projectId],
  );

  const toggleSelectDoc = useCallback((docId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }, []);
  const archivedCount = allProjectDocs.filter((d) => d.archivedAt).length;
  const projectDocs = useMemo(
    () => allProjectDocs.filter((d) => showArchived || !d.archivedAt),
    [allProjectDocs, showArchived],
  );
  const projectFiles = useMemo(
    () => data.files.filter((f) => f.projectId === projectId),
    [data.files, projectId],
  );
  const folders = useMemo(
    () => computeProjectFolders(projectDocs, projectFiles),
    [projectDocs, projectFiles],
  );
  // Every topic name in the project, archived reports too: a rename cannot land on one
  const allTopicNames = useMemo(
    () => computeProjectFolders(allProjectDocs, projectFiles).map((f) => f.name),
    [allProjectDocs, projectFiles],
  );

  const q = query.trim().toLowerCase();

  const filteredDocs = useMemo(() => {
    const matched = projectDocs.filter((doc) => {
      if (section.type === 'pinned' && !doc.pinned) return false;
      if (section.type === 'folder' && doc.folder !== section.name) return false;
      if (q) {
        const hay = `${doc.title} ${doc.takeaway} ${doc.summary} ${doc.folder}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortLibraryDocs(matched, sort);
  }, [projectDocs, q, section, sort]);

  const orderedPinnedInView = useMemo(
    () => orderPinnedDocs(filteredDocs.filter((d) => d.pinned), pinnedOrder),
    [filteredDocs, pinnedOrder],
  );

  const filteredFiles = useMemo(
    () =>
      projectFiles.filter((file) => {
        if (section.type === 'folder' && file.folder !== section.name) return false;
        if (section.type === 'files' && fileTypeFilter && file.fileType !== fileTypeFilter) {
          return false;
        }
        if (q) {
          const hay = `${file.name} ${file.summary} ${file.folder}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    [fileTypeFilter, projectFiles, q, section],
  );

  const listResetKey = `${section.type}:${section.type === 'folder' ? section.name : ''}:${q}:${sort}:${fileTypeFilter}:${showArchived ? '1' : '0'}`;
  const filesProg = useProgressiveList(filteredFiles.length, {
    initial: DEFAULT_SOURCES_VISIBLE,
    step: DEFAULT_SOURCES_VISIBLE,
    resetKey: `files:${projectId ?? ''}:${listResetKey}`,
  });

  // Clean up any selected IDs that are no longer present in the current project view
  const activeSelectedIds = useMemo(() => {
    if (selectedIds.size === 0) return [];
    const live = new Set(filteredDocs.map((d) => d.id));
    return [...selectedIds].filter((id) => live.has(id));
  }, [filteredDocs, selectedIds]);

  const availableFileTypes = useMemo(() => {
    const present = new Set(projectFiles.map((f) => f.fileType));
    return (Object.keys(FILE_TYPE_LABELS) as FileType[]).filter((t) => present.has(t));
  }, [projectFiles]);

  // Fold long topic rails past DEFAULT_TOPICS_VISIBLE while always keeping the selected topic visible
  const hasTopicOverflow = folders.length > DEFAULT_TOPICS_VISIBLE;
  const visibleFolders = useMemo(() => {
    if (showAllTopics || !hasTopicOverflow) return folders;
    const base = folders.slice(0, DEFAULT_TOPICS_VISIBLE);
    if (section.type === 'folder' && !base.some((f) => f.name === section.name)) {
      const selectedFolder = folders.find((f) => f.name === section.name);
      if (selectedFolder) return [...base, selectedFolder];
    }
    return base;
  }, [folders, hasTopicOverflow, section, showAllTopics]);
  const hiddenTopicCount = Math.max(0, folders.length - visibleFolders.length);

  if (!project) {
    return (
      <div className="p-10">
        <p className="text-lead font-semibold">Project not found.</p>
        <Link to="/" className="mt-2 inline-block text-body text-[var(--accent)]">
          ← Back to Portfolio
        </Link>
      </div>
    );
  }

  const panelDecision = decisionPanel.openId
    ? data.decisions.find((d) => d.id === decisionPanel.openId)
    : undefined;

  const selectedPinnedIds = activeSelectedIds.filter((id) =>
    filteredDocs.some((d) => d.id === id && d.pinned),
  );
  const selectedActiveIds = activeSelectedIds.filter((id) =>
    filteredDocs.some((d) => d.id === id && !d.archivedAt),
  );
  const allSelectedArchived =
    activeSelectedIds.length > 0 && selectedActiveIds.length === 0;
  const archiveTargetIds = allSelectedArchived ? activeSelectedIds : selectedActiveIds;
  const visibleFiles = filteredFiles.slice(0, filesProg.shown);
  const pinnedTotal = projectDocs.filter((d) => d.pinned).length;

  return (
    <div>
      <ProjectHeader project={project} here="library" />

      <div className={`${PAGE_COLUMN} grid grid-cols-[224px_1fr] items-start gap-6 py-6`}>
        {/* Topic list */}
        <aside className="pt-0.5">
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setSection({ type: 'all' })}
              className={`flex h-ctl w-full cursor-pointer items-center justify-between rounded-ctl px-2.5 text-body font-normal transition ${
                section.type === 'all'
                  ? 'bg-[var(--surface-2)] font-semibold text-[var(--ink)]'
                  : 'text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]'
              }`}
            >
              <span>All reports</span>
              <span className="tabular text-small">{projectDocs.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setSection({ type: 'pinned' })}
              className={`flex h-ctl w-full cursor-pointer items-center justify-between rounded-ctl px-2.5 text-body font-normal transition ${
                section.type === 'pinned'
                  ? 'bg-[var(--surface-2)] font-semibold text-[var(--ink)]'
                  : 'text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]'
              }`}
            >
              <span>Pinned</span>
              <span className="tabular text-small">{pinnedTotal}</span>
            </button>
          </div>

          {/* No topics yet: no heading with nothing under it */}
          {folders.length > 0 && (
            <div className="mt-5 mb-1 px-2.5 ph-heading">Topics</div>
          )}
          <div className="space-y-0.5">
            {visibleFolders.map((folder) => {
              const isSelected = section.type === 'folder' && section.name === folder.name;
              return (
                <div key={folder.name} data-library-topic={folder.name} className="group relative">
                  <button
                    type="button"
                    onClick={() => setSection({ type: 'folder', name: folder.name })}
                    className={`flex h-ctl w-full cursor-pointer items-center justify-between rounded-ctl pl-2.5 pr-9 text-body transition ${
                      isSelected
                        ? 'bg-[var(--surface-2)] font-semibold text-[var(--ink)]'
                        : 'text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <span className="truncate">{folder.name}</span>
                    {/* The count stays put; the … has its own slot at the row's end */}
                    <span data-topic-count="" className="tabular text-small">
                      {folder.docCount}
                    </span>
                  </button>
                  <TopicMenu
                    projectId={project.id}
                    topic={folder.name}
                    taken={allTopicNames.filter((n) => n !== folder.name)}
                    onRenamed={(to) => {
                      if (isSelected) setSection({ type: 'folder', name: to });
                    }}
                  />
                </div>
              );
            })}
            {hasTopicOverflow && (
              <button
                type="button"
                data-library-topics-more=""
                aria-expanded={showAllTopics}
                onClick={() => setShowAllTopics((v) => !v)}
                className="flex h-ctl w-full cursor-pointer items-center justify-between rounded-ctl px-2.5 text-small font-medium transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
                style={{ color: 'var(--mute)' }}
              >
                <span>
                  {showAllTopics ? 'Show fewer topics' : `+${hiddenTopicCount} more topics`}
                </span>
              </button>
            )}
          </div>

          <div className="h-5" />

          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setSection({ type: 'files' })}
              className={`flex h-ctl w-full cursor-pointer items-center justify-between rounded-ctl px-2.5 text-body font-normal transition ${
                section.type === 'files'
                  ? 'bg-[var(--surface-2)] font-semibold text-[var(--ink)]'
                  : 'text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]'
              }`}
            >
              <span>Sources</span>
              <span className="tabular text-small">{projectFiles.length}</span>
            </button>
          </div>
        </aside>

        {/* Main Pane */}
        <section className="min-w-0 space-y-4">
          {/* Search and view icons only once there is something to search or arrange */}
          {(section.type === 'files' ? projectFiles.length : allProjectDocs.length) > 0 && (
            <div data-library-tools="" className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative min-w-[260px] flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2"
                  style={{ color: 'var(--faint)' }}
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label={section.type === 'files' ? 'Search sources' : 'Search reports'}
                  placeholder={section.type === 'files' ? 'Search sources' : 'Search reports'}
                  className="w-full rounded-ctl border py-1.5 pr-3 pl-9 text-body outline-none focus:border-[var(--accent)]"
                  style={{
                    borderColor: 'var(--line-control)',
                    background: 'var(--card)',
                    color: 'var(--ink)',
                  }}
                />
              </div>

              {section.type === 'files' && availableFileTypes.length > 1 && (
                <span data-library-file-type-filter="">
                  <FilterMenu
                    name="Type"
                    icon={<Filter className="h-3.5 w-3.5" aria-hidden="true" />}
                    value={fileTypeFilter}
                    onChange={setFileTypeFilter}
                    options={[
                      { value: '', label: 'All types' },
                      ...availableFileTypes.map((t) => ({ value: t, label: FILE_TYPE_LABELS[t] })),
                    ]}
                  />
                </span>
              )}

              {section.type !== 'files' && projectDocs.length > 1 && (
                <span data-library-sort="">
                  <FilterMenu
                    name="Sort reports"
                    icon={<ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />}
                    value={sort}
                    onChange={(v) => setSort(v as LibrarySort)}
                    options={SORT_OPTIONS}
                  />
                </span>
              )}

              {section.type !== 'files' && projectDocs.length > 0 && (
                <button
                  type="button"
                  data-library-select-toggle=""
                  aria-pressed={selectMode}
                  onClick={() => {
                    setSelectMode((v) => {
                      if (v) setSelectedIds(new Set());
                      return !v;
                    });
                  }}
                  title={selectMode ? 'Exit bulk selection' : 'Select reports to archive or unpin'}
                  aria-label={selectMode ? 'Exit bulk selection' : 'Select reports'}
                  className="ph-icon-btn"
                  style={selectMode ? { background: 'var(--ink)', color: 'var(--bg)' } : undefined}
                >
                  <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}

              {section.type !== 'files' && archivedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowArchived((v) => !v)}
                  aria-pressed={showArchived}
                  title={`${showArchived ? 'Hide' : 'Show'} archived reports (${archivedCount})`}
                  aria-label={`${showArchived ? 'Hide' : 'Show'} archived reports (${archivedCount})`}
                  data-show-archived="reports"
                  className="ph-icon-btn"
                  style={showArchived ? { background: 'var(--ink)', color: 'var(--bg)' } : undefined}
                >
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              {section.type !== 'files' && <LibraryViewSwitch view={view} onChange={setView} />}
            </div>
          )}

          {section.type !== 'files' && selectMode && (
            <div
              data-library-bulk-bar=""
              className="flex flex-wrap items-center justify-between gap-2 rounded-box border px-3 py-2 text-small"
              style={{ borderColor: 'var(--line-strong)', background: 'var(--surface-2)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="tabular font-semibold" style={{ color: 'var(--ink)' }}>
                  {activeSelectedIds.length} selected
                </span>
                <button
                  type="button"
                  data-bulk-select-visible=""
                  onClick={() => setSelectedIds(new Set(filteredDocs.map((d) => d.id)))}
                  className="cursor-pointer rounded-ctl px-2 py-0.5 font-medium transition hover:bg-[var(--card)]"
                  style={{ color: 'var(--mute)' }}
                >
                  Select all ({filteredDocs.length})
                </button>
                <button
                  type="button"
                  data-bulk-select-older=""
                  onClick={() => {
                    const older = filteredDocs
                      .filter(
                        (d) =>
                          !d.pinned &&
                          !d.archivedAt &&
                          daysBetween(d.updatedAt.slice(0, 10), today) >= 30,
                      )
                      .map((d) => d.id);
                    setSelectedIds(new Set(older));
                  }}
                  className="cursor-pointer rounded-ctl px-2 py-0.5 font-medium transition hover:bg-[var(--card)]"
                  style={{ color: 'var(--mute)' }}
                >
                  Select older (30d+)
                </button>
                {activeSelectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="cursor-pointer rounded-ctl px-2 py-0.5 font-medium transition hover:bg-[var(--card)]"
                    style={{ color: 'var(--mute)' }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {selectedPinnedIds.length > 0 && (
                  <button
                    type="button"
                    data-bulk-unpin=""
                    onClick={async () => {
                      await unpinDocuments(selectedPinnedIds);
                      setSelectedIds(new Set());
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-ctl border px-2.5 py-1 font-semibold transition hover:border-[var(--ink)]"
                    style={{ borderColor: 'var(--line-control)', color: 'var(--ink)' }}
                  >
                    <PinOff className="h-3 w-3" aria-hidden="true" />
                    Unpin ({selectedPinnedIds.length})
                  </button>
                )}
                <button
                  type="button"
                  data-bulk-archive=""
                  disabled={archiveTargetIds.length === 0}
                  onClick={async () => {
                    await setArchivedMany('report', archiveTargetIds, !allSelectedArchived);
                    setSelectedIds(new Set());
                    setSelectMode(false);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-ctl px-2.5 py-1 font-semibold disabled:opacity-40"
                  style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                >
                  <Archive className="h-3 w-3" aria-hidden="true" />
                  {allSelectedArchived
                    ? `Unarchive (${archiveTargetIds.length})`
                    : `Archive (${archiveTargetIds.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode(false);
                    setSelectedIds(new Set());
                  }}
                  className="cursor-pointer rounded-ctl px-2 py-1 font-medium"
                  style={{ color: 'var(--mute)' }}
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {section.type === 'files' && filteredFiles.length === 0 && (
            <div className="ph-open py-3" data-library-empty="sources">
              <EmptyLine text={q || fileTypeFilter ? 'No sources match the filter' : 'No sources yet'} />
            </div>
          )}

          {section.type === 'files' && filteredFiles.length > 0 && (
            <div>
              <div className="ph-heading mb-3 flex items-baseline gap-2 text-lead">
                <span>Sources</span>
                <span className="tabular font-normal" style={{ color: 'var(--mute)' }}>
                  {filteredFiles.length}
                </span>
              </div>
              <div
                className="divide-y divide-[var(--line)] border-t border-b"
                style={{ borderColor: 'var(--ink)' }}
              >
                {visibleFiles.map((file) => {
                  const cert = certaintyMeta(file.certainty);
                  const citedBy = projectDocs.filter((d) =>
                    d.sourceFileIds.includes(file.id),
                  ).length;
                  return (
                    <div
                      key={file.id}
                      data-source-row={file.id}
                      className="flex w-full items-center justify-between gap-4 py-3 pr-1 transition hover:bg-[var(--surface-2)]"
                    >
                      <button
                        type="button"
                        onClick={() => openFilePreview(file.id)}
                        title={`Preview ${file.name}`}
                        className="flex min-w-0 cursor-pointer items-center gap-3 text-left"
                      >
                        <span className="grid w-4 shrink-0 place-items-center" style={{ color: 'var(--mute)' }}>
                          <FileTypeIcon type={file.fileType} className="h-3.5 w-3.5" />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-body font-semibold">{file.name}</div>
                          <div
                            className="tabular mt-0.5 flex gap-3 truncate text-small"
                            style={{ color: 'var(--mute)' }}
                          >
                            <span>{file.topic ?? file.folder}</span>
                            <span>{file.sizeLabel}</span>
                            <span>{formatShortDate(file.updatedAt)}</span>
                          </div>
                        </div>
                      </button>
                      <div className="flex min-w-0 shrink items-center gap-2.5">
                        <SourceLocation file={file} />
                        <span
                          title={cert.hint}
                          className="ph-status"
                          style={{ color: cert.fg }}
                        >
                          {cert.label}
                        </span>
                        <span
                          className="tabular inline-flex items-center gap-1 text-small"
                          style={{ color: 'var(--mute)' }}
                          title={`Used in ${citedBy} ${citedBy === 1 ? 'report' : 'reports'}`}
                        >
                          In {citedBy} {citedBy === 1 ? 'report' : 'reports'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
              <ShowMoreBar
                sectionKey="library-sources"
                shown={filesProg.shown}
                total={filteredFiles.length}
                initial={DEFAULT_SOURCES_VISIBLE}
                step={DEFAULT_SOURCES_VISIBLE}
                noun="sources"
                onMore={filesProg.showMore}
                onAll={filesProg.showAll}
                onFewer={filesProg.showFewer}
              />
            </div>
          )}

          {section.type !== 'files' && (
            <>
              {section.type === 'pinned' && orderedPinnedInView.length > 0 && (
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    data-pinned-manage-toggle=""
                    aria-expanded={pinnedTabManage}
                    onClick={() => setPinnedTabManage((v) => !v)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-ctl px-2 py-0.5 text-small font-medium transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
                    style={{ color: pinnedTabManage ? 'var(--ink)' : 'var(--mute)' }}
                    title="Reorder or bulk unpin pinned reports"
                  >
                    <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                    <span>Manage</span>
                  </button>
                </div>
              )}

              {section.type === 'pinned' && pinnedTabManage && orderedPinnedInView.length > 0 && (
                <PinnedManagerPanel
                  pinned={orderedPinnedInView}
                  onReorder={handleReorderPinned}
                  onUnpinOne={(id) => void unpinDocuments([id])}
                  onUnpinAll={(ids) => void unpinDocuments(ids)}
                  onClose={() => setPinnedTabManage(false)}
                />
              )}

              {filteredDocs.length === 0 ? (
                <div className="ph-open py-3" data-library-empty="reports">
                  <EmptyLine
                    text={q ? 'No reports match the search' : 'No reports here yet'}
                  />
                </div>
              ) : (
                <LibraryReportGroups
                  view={view}
                  docs={filteredDocs}
                  project={project}
                  groupPinned={section.type !== 'pinned'}
                  pinnedOrder={pinnedOrder}
                  onReorderPinned={handleReorderPinned}
                  selection={{
                    active: selectMode,
                    selectedIds,
                    onToggle: toggleSelectDoc,
                  }}
                  resetKey={listResetKey}
                  pageSize={DEFAULT_REPORTS_VISIBLE}
                />
              )}

              {section.type === 'folder' && filteredFiles.length > 0 && (
                <div className="ph-open pt-3">
                  <div className="ph-heading mb-2">
                    Sources <span className="tabular">{filteredFiles.length}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {filteredFiles.map((file) => (
                      <SourceChip key={file.id} file={file} background="var(--surface-2)" />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
      {panelDecision && (
        <DecisionDetailsDrawer
          key={panelDecision.id}
          decision={panelDecision}
          onClose={decisionPanel.close}
        />
      )}
    </div>
  );
}
