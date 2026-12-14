import { useMemo } from 'react';
import { CornerDownRight, FolderOpen, Pin } from 'lucide-react';
import { Link } from 'react-router';
import { computeProjectProgress, findNextDeadline } from '@pharos/schema';
import {
  DECISION_TONE,
  currentPhaseCutoff,
  waitingCounts,
  waitingShortTooltip,
  waitingTooltip,
} from '../lib/counts';
import { formatDeadlineCountdown, formatShortDate, statusMeta } from '../lib/theme';
import { ChangedMark, UnreadMark, WaitingCount, deadlineTone } from '../components/Marks';
import { InfoPopover, ProjectStatusLegend } from '../components/MarkLegends';
import { FirstRunDone, FirstRunPanel } from '../components/FirstRunPanel';
import { ProjectIcon } from '../components/ProjectIcon';
import { PAGE_COLUMN, TopBar } from '../components/TopBar';
import {
  changesTooltip,
  projectChanges,
  unreadCountTooltip,
  unreadReportCount,
} from '../lib/changes';
import { useOnboardingTour } from '../state/onboardingTour';
import { useWorkspace } from '../state/workspace';
import { useCollapsedGroups } from '../lib/projectGroups';
import { buildSidebarTree, liveProjects, showsSectionHeader, type TreeEntry } from '../lib/sidebarTree';
import { GroupHeader } from '../components/GroupHeader';
import { ProjectMarksLegend, SampleMark } from '../components/ProjectMarks';
import type { Project } from '@pharos/schema';

export function PortfolioPage() {
  const { data, today, ownProjectCount } = useWorkspace();
  const tour = useOnboardingTour();

  const waiting = waitingCounts(data);
  // Archived projects are kept (the sidebar's Archived drawer) but not shown or counted here
  const projects = useMemo(() => liveProjects(data.projects), [data.projects]);
  // The same tree as the sidebar: Pinned first, then sections in the owner's order
  const tree = useMemo(() => buildSidebarTree(data.projects), [data.projects]);
  const { collapsed, toggle } = useCollapsedGroups();

  const totalUnreadReports = useMemo(() => {
    const liveIds = new Set(projects.map((p) => p.id));
    return unreadReportCount(
      data.documents.filter((d) => liveIds.has(d.projectId) && !d.archivedAt),
    );
  }, [data.documents, projects]);

  const nearest =
    projects
      .map((project) => {
        const next = findNextDeadline(
          data.items.filter((i) => i.projectId === project.id),
          data.stages.filter((s) => s.projectId === project.id),
          today,
        );
        return next ? { ...next, project } : null;
      })
      .filter((d): d is NonNullable<typeof d> => d !== null)
      .sort((a, b) => a.daysUntil - b.daysUntil)[0] ?? null;

  /** One project row. `inGroup`: it sits under a group header, indented beside the group's guide line. */
  const projectRow = (project: Project, child: boolean, inGroup = false) => {
    const stages = data.stages.filter((s) => s.projectId === project.id);
    const items = data.items.filter((i) => i.projectId === project.id);
    const projectDocs = data.documents.filter((d) => d.projectId === project.id && !d.archivedAt);
    const docCount = projectDocs.length;
    const unread = unreadReportCount(projectDocs);
    const fileCount = data.files.filter((f) => f.projectId === project.id).length;
    const projWaiting = waitingCounts(data, project.id);
    const changes = projectChanges(data, project);
    const progress = computeProjectProgress(stages, items);
    const { phase, cutoff, cutoffPhase } = currentPhaseCutoff(data, project.id, today);
    const otherPhase = cutoffPhase && cutoffPhase.id !== phase?.id ? cutoffPhase : undefined;
    const countdown = cutoff ? formatDeadlineCountdown(cutoff.daysUntil) : null;
    const status = statusMeta(project.status);
    const phaseNumber = phase
      ? [...stages].sort((a, b) => a.order - b.order).findIndex((s) => s.id === phase.id) + 1
      : 0;

    return (
      <div
        key={project.id}
        data-portfolio-project={project.id}
        data-child-of={child ? (project.parentProjectId ?? undefined) : undefined}
        data-in-group={inGroup ? '' : undefined}
        className={`relative grid grid-cols-[1.7fr_1.3fr_1fr_150px_44px] items-center gap-4 border-t px-2 transition hover:bg-[var(--surface-2)] ${
          child ? 'py-2.5' : 'py-3.5'
        }`}
        style={{ borderColor: 'var(--line)' }}
      >
        <div
          className={`flex min-w-0 items-center gap-2.5 ${
            inGroup ? (child ? 'pl-9' : 'pl-5') : child ? 'pl-4' : ''
          }`}
        >
          {child && (
            <CornerDownRight
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: 'var(--faint)' }}
              aria-label="Sub-project of the project above"
            />
          )}
          <ProjectIcon project={project} size="sm" />
          <Link
            to={`/projects/${project.id}`}
            title={project.summary}
            className={`truncate tracking-tight text-inherit no-underline after:absolute after:inset-0 hover:text-[var(--accent)] ${
              child ? 'text-body font-semibold' : 'text-lead font-semibold'
            }`}
          >
            {project.name}
          </Link>
          {project.isSample && (
            <span className="relative z-10 inline-flex">
              <SampleMark />
            </span>
          )}
          {changes.hasUnseen && project.lastViewedAt && (
            <span className="relative z-10 inline-flex">
              <ChangedMark title={changesTooltip(changes, project.lastViewedAt)} />
            </span>
          )}
        </div>

        {!phase && !(cutoff && countdown) ? (
          /* No phases yet: one quiet dash, not a dash for the phase and another for the cutoff */
          <div
            data-phase-none=""
            className="min-w-0 text-body"
            style={{ color: 'var(--faint)' }}
            title="No phases yet"
          >
            —
          </div>
        ) : (
        <div className="min-w-0">
          <div className="truncate text-body font-semibold" title={phase?.title}>
            {phase ? (
              <>
                <span className="tabular" style={{ color: 'var(--faint)' }}>
                  {phaseNumber}/{stages.length}
                </span>{' '}
                {phase.title}
              </>
            ) : (
              '—'
            )}
          </div>
          {cutoff && countdown ? (
            <div
              className="tabular mt-0.5 flex items-center gap-2 text-small"
              style={{ color: countdown.urgent ? deadlineTone(cutoff.daysUntil).fg : 'var(--mute)' }}
              title={`${cutoff.title} · ${formatShortDate(cutoff.dueDate)} · ${deadlineTone(cutoff.daysUntil).word}${otherPhase ? ` · in phase ${otherPhase.title}` : ''}`}
            >
              <span className="truncate">{cutoff.title}</span>
              <span className="shrink-0 font-semibold">{countdown.label}</span>
              {otherPhase && (
                <span className="shrink-0 text-small" style={{ color: 'var(--mute)' }}>
                  {otherPhase.title}
                </span>
              )}
            </div>
          ) : (
            <div className="mt-0.5 text-small" style={{ color: 'var(--faint)' }}>
              —
            </div>
          )}
        </div>
        )}

        <div
          title={`${progress.completedStages} of ${progress.totalStages} phases done · ${progress.completedItems} of ${progress.totalItems} tasks done`}
        >
          <div className="flex items-center gap-2.5">
            <div className="h-1 flex-1 overflow-hidden" style={{ background: 'var(--line)' }}>
              <div
                className="h-full"
                style={{ width: `${progress.percent}%`, background: 'var(--accent)' }}
              />
            </div>
            <span className="tabular w-9 text-right text-body font-bold">{progress.percent}%</span>
          </div>
          <div className="tabular relative z-10 mt-1.5 flex w-fit items-center gap-3 text-small text-[var(--faint)]">
            <span title={`${docCount} ${docCount === 1 ? 'report' : 'reports'}`}>
              {docCount} {docCount === 1 ? 'report' : 'reports'}
            </span>
            {unread > 0 && (
              <span
                data-portfolio-unread={project.id}
                title={unreadCountTooltip(unread)}
                aria-label={unreadCountTooltip(unread)}
                className="inline-flex items-center gap-1 font-semibold"
                style={{ color: 'var(--accent)' }}
              >
                <UnreadMark title={unreadCountTooltip(unread)} />
                {unread} new
              </span>
            )}
            <span title={`${fileCount} source ${fileCount === 1 ? 'file' : 'files'}`}>
              {fileCount} {fileCount === 1 ? 'file' : 'files'}
            </span>
          </div>
        </div>

        <div className="relative z-10 flex flex-wrap items-center gap-1.5 justify-self-start">
          <span
            title={`${status.label}: ${status.hint}`}
            data-project-status={project.status}
            className="ph-status"
            style={{ color: status.fg }}
          >
            {status.label}
          </span>
          {projWaiting.total > 0 && (
            <WaitingCount
              count={projWaiting.total}
              title={waitingShortTooltip(projWaiting)}
              countKey={`waiting:${project.id}`}
            />
          )}
        </div>

        <Link
          to={`/projects/${project.id}/docs`}
          title={`${project.name} Library`}
          aria-label={`${project.name} Library`}
          className="ph-icon-btn relative z-10 justify-self-end"
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </Link>
      </div>
    );
  };

  /** A top-level project and then its sub-projects, one level. */
  const entryRows = (e: TreeEntry, inGroup: boolean) => [
    projectRow(e.project, false, inGroup),
    ...e.children.map((c) => projectRow(c, true, inGroup)),
  ];

  // No project of their own yet: the first screen instead of the Portfolio (except during an
  // active interactive tour, which reveals starter projects so Step 1 can spotlight real rows).
  if (ownProjectCount === 0 && !tour.active) {
    return (
      <>
        <TopBar crumbs={[{ label: 'Portfolio' }]} />
        <div className={`${PAGE_COLUMN} py-10`}>
          <FirstRunPanel />
        </div>
      </>
    );
  }

  return (
    <>
      <TopBar crumbs={[{ label: 'Portfolio' }]} />
      <div className={`${PAGE_COLUMN} py-7`}>
        <h1 className="ph-title">Portfolio</h1>

        {ownProjectCount > 0 && <FirstRunDone />}
        {projects.length > 0 && (
          <>
            {/* Three numbers, each shown once on this screen: no boxes, a rule above */}
            <div
              className="mt-6 grid grid-cols-3 gap-8 border-t pt-3"
              style={{ borderColor: 'var(--ink)' }}
            >
              <div>
                <div className="ph-heading">Projects</div>
                <div className="tabular mt-1 text-title font-bold leading-tight">
                  {projects.length}
                </div>
                {totalUnreadReports > 0 && (
                  <Link
                    to="/inbox?show=reports"
                    data-portfolio-total-unread=""
                    title={unreadCountTooltip(totalUnreadReports)}
                    className="tabular mt-1 inline-flex items-center gap-1.5 text-small font-semibold no-underline hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    <UnreadMark title={unreadCountTooltip(totalUnreadReports)} />
                    {totalUnreadReports} new {totalUnreadReports === 1 ? 'report' : 'reports'}
                  </Link>
                )}
              </div>

              <Link
                to="/inbox"
                title={waitingTooltip(waiting)}
                className="block text-inherit no-underline transition hover:text-[var(--accent)]"
              >
                <div className="ph-heading">Waiting on you</div>
                {waiting.total === 0 ? (
                  <div className="mt-2.5 text-body font-semibold">Nothing waiting</div>
                ) : (
                  <div className="flex items-baseline gap-3">
                    <span
                      data-count="waiting"
                      className="tabular mt-1 text-title font-bold leading-tight"
                      style={{ color: DECISION_TONE.fg }}
                    >
                      {waiting.total}
                    </span>
                    <span className="tabular flex items-center gap-3 text-body" style={{ color: 'var(--mute)' }}>
                      <span
                        title={`${waiting.decisions} ${waiting.decisions === 1 ? 'decision' : 'decisions'} to answer`}
                        aria-label={`${waiting.decisions} decisions`}
                      >
                        {waiting.decisions} {waiting.decisions === 1 ? 'decision' : 'decisions'}
                      </span>
                      <span
                        title={`${waiting.comments} ${waiting.comments === 1 ? 'comment' : 'comments'} to read`}
                        aria-label={`${waiting.comments} comments`}
                      >
                        {waiting.comments} {waiting.comments === 1 ? 'comment' : 'comments'}
                      </span>
                    </span>
                  </div>
                )}
              </Link>

              <Link
                to={
                  nearest
                    ? nearest.itemId
                      ? `/projects/${nearest.project.id}?task=${encodeURIComponent(nearest.itemId)}`
                      : `/projects/${nearest.project.id}`
                    : '/'
                }
                data-nearest-cutoff
                title={
                  nearest
                    ? `${nearest.title} · ${formatShortDate(nearest.dueDate)} · ${deadlineTone(nearest.daysUntil).word}`
                    : 'No cutoff ahead'
                }
                className="block text-inherit no-underline transition hover:text-[var(--accent)]"
              >
                <div className="ph-heading">Next cutoff</div>
                <div className="flex items-baseline gap-3">
                  <span
                    className="tabular mt-1 text-title font-bold leading-tight"
                    style={{ color: nearest ? deadlineTone(nearest.daysUntil).fg : 'var(--ink)' }}
                  >
                    {nearest ? formatDeadlineCountdown(nearest.daysUntil).label : '—'}
                  </span>
                  {nearest && (
                    <span className="flex min-w-0 gap-3 text-body" style={{ color: 'var(--mute)' }}>
                      <span className="truncate">{nearest.project.name}</span>
                      <span className="tabular shrink-0">{formatShortDate(nearest.dueDate)}</span>
                    </span>
                  )}
                </div>
              </Link>
            </div>

            {/* One row per project; the row opens the project, the folder icon opens its Library */}
            <section className="mt-10 border-b" style={{ borderColor: 'var(--line)' }}>
              <div
                className="grid grid-cols-[1.7fr_1.3fr_1fr_150px_44px] items-center gap-4 border-b px-2 pb-2 text-small font-semibold"
                style={{ borderColor: 'var(--ink)', color: 'var(--mute)' }}
              >
                <span className="-my-1 flex items-center gap-0.5">
                  Project
                  <InfoPopover
                    label="What the project icon means"
                    width={330}
                    align="left"
                  >
                    <ProjectMarksLegend />
                  </InfoPopover>
                </span>
                <span>Current phase and next cutoff</span>
                <span>Progress</span>
                <span className="-my-1 flex items-center gap-0.5">
                  Status
                  <InfoPopover label="What the status words mean" width={310} align="left">
                    <ProjectStatusLegend />
                  </InfoPopover>
                </span>
                <span className="sr-only">Library</span>
              </div>

              <div>
                {tree.pinned.length > 0 && (
                  /* Pinned projects come first and are always open, as in the sidebar */
                  <div data-portfolio-pinned="">
                    <div className="border-t px-2 pt-4 pb-1 text-body" style={{ borderColor: 'var(--line)' }}>
                      <div
                        className="flex h-ctl-sm items-center gap-1.5"
                        style={{ color: 'var(--mute)' }}
                        title="Pinned projects"
                      >
                        <Pin className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="font-semibold">Pinned</span>
                        <span className="tabular font-normal" style={{ color: 'var(--faint)' }}>
                          {tree.pinned.length}
                        </span>
                      </div>
                    </div>
                    <div data-portfolio-pinned-members="" className="relative mb-4">
                      <span
                        aria-hidden="true"
                        data-group-guide=""
                        className="pointer-events-none absolute top-0 bottom-3 left-3.5 z-10 w-px"
                        style={{ background: 'var(--line)' }}
                      />
                      {tree.pinned.flatMap((e) => entryRows(e, true))}
                    </div>
                  </div>
                )}
                {tree.sections.map((s) => {
                  const header = showsSectionHeader(s);
                  const open = !header || !collapsed.has(s.name);
                  return (
                    <div key={s.name} data-portfolio-group={s.name}>
                      {header && (
                        <div className="border-t px-2 pt-4 pb-1 text-body" style={{ borderColor: 'var(--line)' }}>
                          <GroupHeader
                            name={s.name}
                            count={s.count}
                            open={open}
                            onToggle={() => toggle(s.name)}
                            className="h-ctl-sm"
                          />
                        </div>
                      )}
                      {open && header ? (
                        /* Members sit indented under their header, beside a thin guide line that
                           runs from the header to the last member; a gap closes the group */
                        <div data-portfolio-group-members={s.name} className="relative mb-4">
                          <span
                            aria-hidden="true"
                            data-group-guide=""
                            className="pointer-events-none absolute top-0 bottom-3 left-3.5 z-10 w-px"
                            style={{ background: 'var(--line)' }}
                          />
                          {s.entries.flatMap((e) => entryRows(e, true))}
                        </div>
                      ) : (
                        open && s.entries.flatMap((e) => entryRows(e, false))
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>
    </>
  );
}
