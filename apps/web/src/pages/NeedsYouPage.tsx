import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Archive, ChevronDown, ChevronRight, CircleHelp, CornerDownRight, FileText, MessageSquareText } from 'lucide-react';
import { DecisionDetailsPanel } from '../components/DecisionDetails';
import { EmptyLine } from '../components/EmptyLine';
import { DecisionRow } from '../components/DecisionRow';
import {
  COMMENT_TONE,
  CommentRow,
  InboxProjectTag,
  ProjectNameForReaders,
  TidyRow,
} from '../components/InboxRows';
import { ShowMoreBar, useProgressiveList } from '../components/ListScaleControls';
import { UnreadMark } from '../components/Marks';
import { Picker } from '../components/Picker';
import { ProjectIcon } from '../components/ProjectIcon';
import { PAGE_COLUMN, TopBar } from '../components/TopBar';
import { isReportUnread, unreadCountTooltip } from '../lib/changes';
import { buildSidebarTree } from '../lib/sidebarTree';
import { DECISION_TONE, ownerComments, waitingCounts, waitingTooltip } from '../lib/counts';
import { useDecisionParam } from '../lib/decisionDetails';
import { DEFAULT_ANSWERED_VISIBLE, DEFAULT_INBOX_VISIBLE } from '../lib/libraryPrefs';
import { formatShortDate } from '../lib/theme';
import { useOwnerActions } from '../state/ownerActions';
import { useWorkspace } from '../state/workspace';

type Show = 'all' | 'decisions' | 'comments' | 'reports';

function Section({
  label,
  count,
  countKey,
  color,
  icon,
  collapseKey,
  collapsed,
  onToggleCollapse,
  action,
  children,
}: {
  label: string;
  count: number;
  countKey?: string;
  /** Kept for callers; headings are ink, the orange is on the row that waits. */
  color?: string;
  icon?: ReactNode;
  collapseKey?: string;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /** One button for the whole section, at the end of its heading. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3" aria-label={label}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="ph-heading flex items-baseline gap-2 text-lead">
          {onToggleCollapse && (
            <button
              type="button"
              data-section-collapse={collapseKey}
              aria-expanded={!collapsed}
              aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${label}`}
              onClick={onToggleCollapse}
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-ctl transition hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--mute)' }}
            >
              {collapsed ? (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          {label}
          <span className="tabular font-normal" style={{ color: 'var(--mute)' }} data-count={countKey}>
            {count}
          </span>
        </h2>
        {action}
      </div>
      {!collapsed && children}
    </section>
  );
}

function RowList({ children }: { children: ReactNode }) {
  return (
    <div
      className="divide-y divide-[var(--line)] border-t border-b"
      style={{ borderColor: 'var(--ink)' }}
    >
      {children}
    </div>
  );
}

/**
 * The Inbox is the one list of what waits on the owner across projects: decisions as rows
 * (each opens its details panel beside the list) and comments agents addressed to the owner.
 * Report requests are not shown: Pharos does not ask agents for reports.
 */
export function NeedsYouPage() {
  const { data } = useWorkspace();
  const tree = useMemo(() => buildSidebarTree(data.projects), [data.projects]);
  const [params, setParams] = useSearchParams();
  const rawShow = params.get('show');
  const show: Show =
    rawShow === 'decisions' || rawShow === 'comments' || rawShow === 'reports' ? rawShow : 'all';
  const setShow = (nextShow: Show) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextShow === 'all') next.delete('show');
        else next.set('show', nextShow);
        return next;
      },
      { replace: true },
    );
  // One project only (?project=<id>), as the project header's waiting count links here
  const projectParam = params.get('project');
  const project = projectParam ? data.projects.find((p) => p.id === projectParam) : undefined;
  const projectId = project?.id;
  const setProject = (id: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('project', id);
        else next.delete('project');
        return next;
      },
      { replace: true },
    );
  const inProject = (thing: { projectId: string }) => !projectId || thing.projectId === projectId;
  // Counts for one project carry its id, so they never mix with the all-projects counts
  const countKey = (key: string) => (projectId ? `${key}:${projectId}` : key);

  const openDecisions = data.decisions.filter((d) => d.status === 'open' && inProject(d));
  const resolvedDecisions = data.decisions.filter((d) => d.status !== 'open' && inProject(d));
  const comments = ownerComments(data, projectId);
  const liveProjectIds = useMemo(
    () => new Set(data.projects.filter((p) => !p.archivedAt).map((p) => p.id)),
    [data.projects],
  );
  const unreadReports = useMemo(
    () =>
      data.documents
        .filter(
          (d) =>
            !d.archivedAt &&
            isReportUnread(d) &&
            inProject(d) &&
            (Boolean(projectId) || liveProjectIds.has(d.projectId)),
        )
        .sort((a, b) =>
          a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? 1 : -1) : a.id < b.id ? 1 : -1,
        ),
    [data.documents, projectId, liveProjectIds],
  );
  // Optional tidying, so it is listed here but not counted as waiting on the owner
  const tidy = (data.tidySuggestions ?? []).filter(
    (s) => inProject(s) && (Boolean(projectId) || liveProjectIds.has(s.projectId)),
  );
  const { answerTidy } = useOwnerActions();
  const waiting = waitingCounts(data, projectId);
  const { openId, close } = useDecisionParam();
  const selected = openId ? data.decisions.find((d) => d.id === openId) : undefined;
  const shows = (kind: Show) => show === 'all' || show === kind;
  const [answeredCollapsed, setAnsweredCollapsed] = useState(false);

  const filterResetKey = `${projectId ?? 'all'}:${show}`;
  const openSelectedIdx = selected ? openDecisions.findIndex((d) => d.id === selected.id) : -1;
  const resolvedSelectedIdx = selected
    ? resolvedDecisions.findIndex((d) => d.id === selected.id)
    : -1;

  const openDecProg = useProgressiveList(openDecisions.length, {
    initial: DEFAULT_INBOX_VISIBLE,
    step: DEFAULT_INBOX_VISIBLE,
    resetKey: `open-dec:${filterResetKey}`,
    ensureMin: openSelectedIdx >= 0 ? openSelectedIdx + 1 : 0,
  });
  const commentsProg = useProgressiveList(comments.length, {
    initial: DEFAULT_INBOX_VISIBLE,
    step: DEFAULT_INBOX_VISIBLE,
    resetKey: `comments:${filterResetKey}`,
  });
  const reportsProg = useProgressiveList(unreadReports.length, {
    initial: DEFAULT_INBOX_VISIBLE,
    step: DEFAULT_INBOX_VISIBLE,
    resetKey: `reports:${filterResetKey}`,
  });
  const answeredProg = useProgressiveList(resolvedDecisions.length, {
    initial: DEFAULT_ANSWERED_VISIBLE,
    step: 20,
    resetKey: `answered:${filterResetKey}`,
    ensureMin: resolvedSelectedIdx >= 0 ? resolvedSelectedIdx + 1 : 0,
  });

  // Nothing at all to show: one quiet line instead of empty sections
  const allEmpty =
    show === 'all' &&
    openDecisions.length === 0 &&
    comments.length === 0 &&
    unreadReports.length === 0 &&
    tidy.length === 0 &&
    resolvedDecisions.length === 0;

  return (
    <>
      <TopBar crumbs={[{ label: 'Portfolio', to: '/' }, { label: 'Inbox' }]} />
      <div className={`${PAGE_COLUMN} space-y-8 py-7`}>
        <div className="flex items-center gap-4">
          <div className="flex min-w-0 flex-1 items-baseline gap-4">
            <h1 className="ph-title flex items-baseline gap-3" title={waitingTooltip(waiting)}>
              Inbox
              <span
                data-count={countKey('waiting')}
                className="tabular font-normal"
                style={{ color: waiting.total > 0 ? DECISION_TONE.fg : 'var(--mute)' }}
              >
                {waiting.total}
              </span>
            </h1>
            {unreadReports.length > 0 && (
              <span
                data-inbox-new-reports-badge=""
                title={unreadCountTooltip(unreadReports.length)}
                aria-label={unreadCountTooltip(unreadReports.length)}
                className="tabular inline-flex items-center gap-1.5 text-body font-semibold"
                style={{ color: 'var(--accent)' }}
              >
                <UnreadMark title={unreadCountTooltip(unreadReports.length)} />
                {unreadReports.length} new {unreadReports.length === 1 ? 'report' : 'reports'}
              </span>
            )}
          </div>
          <Picker
            label="Project"
            value={projectId ?? ''}
            onChange={setProject}
            className="w-[220px]"
            options={[
              { value: '', label: 'All projects' },
              // In the sidebar's order: Pinned, then sections, each sub-project right under its
              // parent and set in a little, then the archived projects
              ...[
                ...tree.pinned,
                ...tree.sections.flatMap((s) => s.entries),
                ...tree.archived.map((project) => ({ project, children: [] })),
              ].flatMap((e) => [
                {
                  value: e.project.id,
                  label: e.project.name,
                  icon: <ProjectIcon project={e.project} size="sm" />,
                },
                ...e.children.map((c) => ({
                  value: c.id,
                  label: c.name,
                  icon: (
                    <span
                      data-picker-child
                      className="inline-flex shrink-0 items-center gap-1 pl-2"
                    >
                      <CornerDownRight
                        className="h-3 w-3"
                        style={{ color: 'var(--faint)' }}
                        aria-label={`Sub-project of ${e.project.name}`}
                      />
                      <ProjectIcon project={c} size="sm" />
                    </span>
                  ),
                })),
              ]),
            ]}
          />
          <Picker
            label="Show"
            value={show}
            onChange={(v) => setShow(v as Show)}
            className="w-[190px]"
            options={[
              { value: 'all', label: 'All' },
              {
                value: 'decisions',
                label: 'Decisions',
                icon: <CircleHelp className="h-3.5 w-3.5" style={{ color: DECISION_TONE.fg }} />,
              },
              {
                value: 'comments',
                label: 'Comments',
                icon: (
                  <MessageSquareText className="h-3.5 w-3.5" style={{ color: COMMENT_TONE.fg }} />
                ),
              },
              {
                value: 'reports',
                label: 'New reports',
                icon: <FileText className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />,
              },
            ]}
          />
        </div>

        <div
          className={
            selected
              ? 'grid items-start gap-6 lg:grid-cols-[minmax(420px,560px)_minmax(0,1fr)]'
              : 'block'
          }
        >
          <div className="min-w-0 space-y-6">
            {allEmpty && (
              <div data-inbox-empty>
                <EmptyLine text="Nothing waiting on you" />
              </div>
            )}
            {!allEmpty && shows('decisions') && (
              <Section
                label="Decisions"
                count={openDecisions.length}
                countKey={countKey('decisions')}
                color={DECISION_TONE.fg}
              >
                {openDecisions.length === 0 ? (
                  <EmptyLine text="No decisions to answer" />
                ) : (
                  <>
                    <RowList>
                      {openDecisions.slice(0, openDecProg.shown).map((dec) => (
                        <DecisionRow key={dec.id} decision={dec} showProject />
                      ))}
                    </RowList>
                    <ShowMoreBar
                      sectionKey="inbox-decisions"
                      shown={openDecProg.shown}
                      total={openDecisions.length}
                      initial={DEFAULT_INBOX_VISIBLE}
                      step={DEFAULT_INBOX_VISIBLE}
                      noun="decisions"
                      onMore={openDecProg.showMore}
                      onAll={openDecProg.showAll}
                      onFewer={openDecProg.showFewer}
                    />
                  </>
                )}
              </Section>
            )}

            {!allEmpty && shows('comments') && (
              <Section
                label="Comments"
                count={comments.length}
                countKey={countKey('comments')}
                color={COMMENT_TONE.fg}
              >
                {comments.length === 0 ? (
                  <EmptyLine text="No comments for you" />
                ) : (
                  <>
                    <RowList>
                      {comments.slice(0, commentsProg.shown).map((c) => (
                        <CommentRow key={c.id} comment={c} />
                      ))}
                    </RowList>
                    <ShowMoreBar
                      sectionKey="inbox-comments"
                      shown={commentsProg.shown}
                      total={comments.length}
                      initial={DEFAULT_INBOX_VISIBLE}
                      step={DEFAULT_INBOX_VISIBLE}
                      noun="comments"
                      onMore={commentsProg.showMore}
                      onAll={commentsProg.showAll}
                      onFewer={commentsProg.showFewer}
                    />
                  </>
                )}
              </Section>
            )}

            {!allEmpty && shows('reports') && (unreadReports.length > 0 || show === 'reports') && (
              <Section
                label="New reports"
                count={unreadReports.length}
                countKey={countKey('new-reports')}
                color="var(--accent)"
              >
                {unreadReports.length === 0 ? (
                  <EmptyLine text="All reports opened" />
                ) : (
                  <>
                    <RowList>
                      {unreadReports.slice(0, reportsProg.shown).map((doc) => {
                        const docProject = data.projects.find((p) => p.id === doc.projectId);
                        return (
                          <div
                            key={doc.id}
                            data-new-report-row={doc.id}
                            className="relative flex items-center gap-2 px-2 py-3 transition hover:bg-[var(--surface-2)] sm:gap-3"
                          >
                            <InboxProjectTag
                              project={docProject}
                              to={`/projects/${doc.projectId}/docs/${doc.id}`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline gap-2">
                                <Link
                                  to={`/projects/${doc.projectId}/docs/${doc.id}`}
                                  className="truncate text-body font-semibold text-inherit no-underline after:absolute after:inset-0 hover:text-[var(--accent)]"
                                >
                                  <ProjectNameForReaders project={docProject} />
                                  {doc.title}
                                </Link>
                                <span
                                  className="shrink-0 text-small"
                                  style={{ color: 'var(--faint)' }}
                                >
                                  {doc.topic ?? doc.folder}
                                </span>
                              </div>
                              {doc.takeaway && (
                                <span
                                  className="mt-0.5 block truncate text-small"
                                  style={{ color: 'var(--mute)' }}
                                >
                                  {doc.takeaway}
                                </span>
                              )}
                            </div>
                            <span
                              className="tabular shrink-0 text-small"
                              style={{ color: 'var(--faint)' }}
                            >
                              {formatShortDate(doc.updatedAt)}
                            </span>
                            {/* After the date, as on comment rows: the project slot starts every row */}
                            <UnreadMark title="Not opened yet" />
                          </div>
                        );
                      })}
                    </RowList>
                    <ShowMoreBar
                      sectionKey="inbox-reports"
                      shown={reportsProg.shown}
                      total={unreadReports.length}
                      initial={DEFAULT_INBOX_VISIBLE}
                      step={DEFAULT_INBOX_VISIBLE}
                      noun="reports"
                      onMore={reportsProg.showMore}
                      onAll={reportsProg.showAll}
                      onFewer={reportsProg.showFewer}
                    />
                  </>
                )}
              </Section>
            )}

            {show === 'all' && tidy.length > 0 && (
              <Section
                label="Suggested tidying"
                count={tidy.length}
                countKey={countKey('tidy')}
                action={
                  <button
                    type="button"
                    data-tidy-all=""
                    onClick={() => void answerTidy(tidy, true)}
                    title="Archive the reports and dismiss the decisions listed here"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-ctl px-2.5 py-1 text-small font-semibold"
                    style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                  >
                    <Archive className="h-3 w-3" aria-hidden="true" />
                    Tidy up ({tidy.length})
                  </button>
                }
              >
                {/* Every row shows: the button acts on all of them */}
                <RowList>
                  {tidy.map((s) => (
                    <TidyRow
                      key={s.id}
                      suggestion={s}
                      onKeep={() => void answerTidy([s], false)}
                    />
                  ))}
                </RowList>
              </Section>
            )}

            {shows('decisions') && resolvedDecisions.length > 0 && (
              <Section
                label="Answered"
                count={resolvedDecisions.length}
                color="var(--mute)"
                collapseKey="answered"
                collapsed={answeredCollapsed && resolvedSelectedIdx === -1}
                onToggleCollapse={() => setAnsweredCollapsed((v) => !v)}
              >
                <RowList>
                  {resolvedDecisions.slice(0, answeredProg.shown).map((dec) => (
                    <DecisionRow key={dec.id} decision={dec} showProject />
                  ))}
                </RowList>
                <ShowMoreBar
                  sectionKey="inbox-answered"
                  shown={answeredProg.shown}
                  total={resolvedDecisions.length}
                  initial={DEFAULT_ANSWERED_VISIBLE}
                  step={20}
                  noun="answered decisions"
                  onMore={answeredProg.showMore}
                  onAll={answeredProg.showAll}
                  onFewer={answeredProg.showFewer}
                />
              </Section>
            )}
          </div>

          {selected && (
            <DecisionDetailsPanel key={selected.id} decision={selected} onClose={close} />
          )}
        </div>
      </div>
    </>
  );
}
