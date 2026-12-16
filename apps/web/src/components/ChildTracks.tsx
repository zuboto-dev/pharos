import { Calendar } from 'lucide-react';
import { Link } from 'react-router';
import { computeProjectProgress } from '@pharos/schema';
import { currentPhaseCutoff } from '../lib/counts';
import { formatDeadlineCountdown, formatShortDate } from '../lib/theme';
import { useWorkspace } from '../state/workspace';
import { deadlineTone } from './Marks';
import { ProjectIcon } from './ProjectIcon';
import { SampleMark } from './ProjectMarks';

/**
 * The parts of a parent project side by side: each sub-project with its progress and its next
 * cutoff. Shows nothing for a project without sub-projects.
 */
export function ChildTracks({ projectId }: { projectId: string }) {
  const { data, today } = useWorkspace();
  const children = data.projects.filter(
    (p) => p.parentProjectId === projectId && p.id !== projectId && !p.archivedAt,
  );
  if (children.length === 0) return null;

  return (
    <section className="ph-panel overflow-hidden" aria-label="Sub-projects of this project">
      <div
        className="border-b px-4 py-2 text-small font-semibold"
        style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
      >
        Sub-projects <span className="tabular font-normal text-[var(--faint)]">{children.length}</span>
      </div>
      <div>
        {children.map((child) => {
          const progress = computeProjectProgress(
            data.stages.filter((s) => s.projectId === child.id),
            data.items.filter((i) => i.projectId === child.id),
          );
          const { cutoff } = currentPhaseCutoff(data, child.id, today);
          const countdown = cutoff ? formatDeadlineCountdown(cutoff.daysUntil) : null;
          const cutoffLink =
            cutoff?.itemId !== undefined
              ? `/projects/${child.id}?task=${encodeURIComponent(cutoff.itemId)}`
              : `/projects/${child.id}`;
          return (
            <div
              key={child.id}
              data-child-track={child.id}
              className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-4 border-t px-4 py-2.5 first:border-t-0"
              style={{ borderColor: 'var(--line)' }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <ProjectIcon project={child} size="sm" />
                <Link
                  to={`/projects/${child.id}`}
                  title={child.summary}
                  className="truncate text-body font-semibold text-inherit no-underline hover:text-[var(--accent)]"
                >
                  {child.name}
                </Link>
                {child.isSample && <SampleMark />}
              </div>

              <div
                className="flex items-center gap-2"
                data-child-progress={progress.percent}
                title={`${progress.completedStages} of ${progress.totalStages} phases done · ${progress.completedItems} of ${progress.totalItems} tasks done`}
              >
                <div
                  className="h-1.5 flex-1 overflow-hidden rounded-ctl"
                  style={{ background: 'var(--surface-2)' }}
                >
                  <div
                    className="h-full"
                    style={{ width: `${progress.percent}%`, background: 'var(--accent)' }}
                  />
                </div>
                <span className="tabular w-9 text-right text-body font-bold">
                  {progress.percent}%
                </span>
              </div>

              {cutoff && countdown ? (
                <Link
                  to={cutoffLink}
                  data-child-cutoff={child.id}
                  title={`${cutoff.title} · ${formatShortDate(cutoff.dueDate)} · ${deadlineTone(cutoff.daysUntil).word}`}
                  className="tabular flex min-w-0 items-center gap-1 text-small no-underline"
                  style={{ color: countdown.urgent ? 'var(--warn)' : 'var(--mute)' }}
                >
                  <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{cutoff.title}</span>
                  <span className="shrink-0 font-semibold">{countdown.label}</span>
                </Link>
              ) : (
                <span
                  role="img"
                  aria-label="No cutoff ahead"
                  title="No cutoff ahead"
                  className="text-small"
                  style={{ color: 'var(--faint)' }}
                >
                  —
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
