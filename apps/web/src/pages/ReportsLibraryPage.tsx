import { useEffect, useMemo, useState } from 'react';
import { Archive, Search } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { computeProjectFolders } from '@pharos/schema';
import { DecisionDetailsDrawer } from '../components/DecisionDetails';
import { EmptyLine } from '../components/EmptyLine';
import { LibraryReportGroups, LibraryViewSwitch, useLibraryView } from '../components/LibraryViews';
import { FileTypeIcon } from '../components/FilePreviewDrawer';
import { TopicMenu } from '../components/OwnerMenu';
import { ProjectHeader } from '../components/ProjectHeader';
import { SourceChip } from '../components/SourceChip';
import { PAGE_COLUMN } from '../components/TopBar';
import { SourceLocation } from '../components/SourceLocation';
import { useDecisionParam } from '../lib/decisionDetails';
import { certaintyMeta, formatShortDate } from '../lib/theme';
import { useWorkspace } from '../state/workspace';

type LibrarySection =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'folder'; name: string }
  | { type: 'files' };

export function ReportsLibraryPage() {
  const { projectId } = useParams();
  const { data, getProject, openFilePreview } = useWorkspace();
  const [searchParams] = useSearchParams();
  const initialSection = (): LibrarySection => ({ type: 'all' });

  // One filter system: the list on the left picks what is shown, the search box narrows it.
  const [section, setSection] = useState<LibrarySection>(initialSection);
  const [query, setQuery] = useState('');
  const [view, setView] = useLibraryView();
  // Archived reports are hidden unless the owner shows them
  const [showArchived, setShowArchived] = useState(false);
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
    setShowArchived(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, resetKey]);

  const project = projectId ? getProject(projectId) : undefined;
  const allProjectDocs = useMemo(
    () => data.documents.filter((d) => d.projectId === projectId),
    [data.documents, projectId],
  );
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

  const q = query.trim().toLowerCase();
  const panelDecision = decisionPanel.openId
    ? data.decisions.find((d) => d.id === decisionPanel.openId)
    : undefined;

  const filteredDocs = projectDocs.filter((doc) => {
    if (section.type === 'pinned' && !doc.pinned) return false;
    if (section.type === 'folder' && doc.folder !== section.name) return false;
    if (q) {
      const hay = `${doc.title} ${doc.takeaway} ${doc.summary} ${doc.folder}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filteredFiles = projectFiles.filter((file) => {
    if (section.type === 'folder' && file.folder !== section.name) return false;
    if (q) {
      const hay = `${file.name} ${file.summary} ${file.folder}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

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
              <span className="tabular text-small">
                {projectDocs.filter((d) => d.pinned).length}
              </span>
            </button>
          </div>

          {/* No topics yet: no heading with nothing under it */}
          {folders.length > 0 && (
            <div className="mt-5 mb-1 px-2.5 ph-heading">Topics</div>
          )}
          <div className="space-y-0.5">
            {folders.map((folder) => {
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
            {section.type !== 'files' && (
              <LibraryViewSwitch view={view} onChange={setView} />
            )}
          </div>
          )}

          {section.type === 'files' && filteredFiles.length === 0 && (
            <div className="ph-open py-3" data-library-empty="sources">
              <EmptyLine
                text={q ? 'No sources match the search' : 'No sources yet'}
              />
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
                {filteredFiles.map((file) => {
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
            </div>
          )}

          {section.type !== 'files' && (
            <>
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
