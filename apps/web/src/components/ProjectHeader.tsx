import { useState } from 'react';
import { NavLink } from 'react-router';
import { computeProjectProgress, type Project } from '@pharos/schema';
import { unreadCountTooltip, unreadReportCount } from '../lib/changes';
import { statusMeta } from '../lib/theme';
import { useWorkspace } from '../state/workspace';
import { ProjectAppearancePicker, ProjectIcon } from './ProjectIcon';
import { Chip, PageTitle, TopBar, type Crumb } from './TopBar';
import { UnreadMark } from './Marks';
import { WaitingMenu } from './WaitingMenu';

/** The project's place in the path: the second step on every project screen (the name says it; no icon). */
export function projectCrumb(project: Project): Crumb {
  return { label: project.name, to: `/projects/${project.id}` };
}

/** How far the project is, as a small bar and its number, at the icon-button height. */
function ProgressMark({ project }: { project: Project }) {
  const { data } = useWorkspace();
  const stages = data.stages.filter((s) => s.projectId === project.id);
  const items = data.items.filter((i) => i.projectId === project.id);
  const progress = computeProjectProgress(stages, items);
  const tip = `Progress ${progress.percent}%: ${progress.completedStages} of ${progress.totalStages} phases done · ${progress.completedItems} of ${progress.totalItems} tasks done`;
  return (
    <span
      data-project-progress={progress.percent}
      role="img"
      title={tip}
      aria-label={tip}
      className="inline-flex h-ctl-sm items-center gap-2 px-1.5"
    >
      <span
        className="block h-1 w-[88px] overflow-hidden"
        style={{ background: 'var(--line)' }}
      >
        <span
          className="block h-full transition-all"
          style={{ width: `${progress.percent}%`, background: 'var(--accent)' }}
        />
      </span>
      <span className="tabular text-small font-bold">{progress.percent}%</span>
    </span>
  );
}

/** Tabs are words with an ink rule under the open one; no filled pill, no icon. */
const TAB = ({ isActive }: { isActive: boolean }) =>
  `-mb-px inline-flex h-ctl items-center gap-1.5 border-b-2 text-body font-semibold no-underline transition ${
    isActive
      ? 'border-[var(--ink)] text-[var(--ink)]'
      : 'border-transparent text-[var(--mute)] hover:text-[var(--ink)]'
  }`;

/**
 * The project screens' top: the one top bar (path on the left; the orange waiting number and
 * progress on the right), then the title block with the category and status chips, the goal,
 * and the Roadmap and Library tabs.
 */
export function ProjectHeader({ project, here }: { project: Project; here?: 'library' }) {
  const { data, updateProjectAppearance } = useWorkspace();
  const [pickerOpen, setPickerOpen] = useState(false);
  const projectDocs = data.documents.filter((d) => d.projectId === project.id && !d.archivedAt);
  const docCount = projectDocs.length;
  const unread = unreadReportCount(projectDocs);
  const status = statusMeta(project.status);

  const crumbs: Crumb[] = [{ label: 'Portfolio', to: '/' }, projectCrumb(project)];
  if (here === 'library') crumbs.push({ label: 'Library' });

  return (
    <>
      <TopBar
        crumbs={crumbs}
        actions={
          <>
            {/* What waits on the owner here: the sidebar's orange number, with the list */}
            <WaitingMenu project={project} />
            <ProgressMark project={project} />
          </>
        }
      />
      <PageTitle
        icon={
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setPickerOpen((v) => !v)}
            title="Change project icon"
            aria-label="Change project icon"
            aria-expanded={pickerOpen}
            className="ph-icon-btn ghost cursor-pointer p-0"
          >
            <ProjectIcon project={project} size="lg" />
          </button>
        }
        title={project.name}
        chips={
          <>
            <Chip kind="kind" title={`Category: ${project.category}`}>
              {project.category}
            </Chip>
            <Chip
              kind="state"
              fg={status.fg}
              soft={status.soft}
              title={`${status.label}: ${status.hint}`}
            >
              {status.label}
            </Chip>
          </>
        }
        beside={
          pickerOpen && (
            <ProjectAppearancePicker
              project={project}
              onChange={(patch) => updateProjectAppearance(project.id, patch)}
              onClose={() => setPickerOpen(false)}
            />
          )
        }
        line={project.goal}
        tabs={
          <>
            <NavLink to={`/projects/${project.id}`} end className={TAB}>
              Roadmap
            </NavLink>
            <NavLink to={`/projects/${project.id}/docs`} className={TAB}>
              Library
              <span
                className="tabular font-normal"
                data-tab-count=""
                title={`${docCount} reports`}
              >
                {docCount}
              </span>
              {unread > 0 && (
                <span
                  data-tab-unread=""
                  title={unreadCountTooltip(unread)}
                  aria-label={unreadCountTooltip(unread)}
                  className="tabular inline-flex items-center gap-1 text-small font-semibold"
                  style={{ color: 'var(--accent)' }}
                >
                  <UnreadMark title={unreadCountTooltip(unread)} />
                  {unread}
                </span>
              )}
            </NavLink>
          </>
        }
      />
    </>
  );
}
