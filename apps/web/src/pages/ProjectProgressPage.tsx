import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { computeChangesSince } from '@pharos/schema';
import { ListTodo } from 'lucide-react';
import { ChildTracks } from '../components/ChildTracks';
import { EmptyLine } from '../components/EmptyLine';
import { LibraryReports } from '../components/LibraryViews';
import { ProjectHeader } from '../components/ProjectHeader';
import { SensecapeRoadmap } from '../components/SensecapeRoadmap';
import { DEFAULT_VIEW } from '../components/map/registry';
import { PAGE_COLUMN } from '../components/TopBar';
import { isReportChanged } from '../lib/changes';
import { useWorkspace } from '../state/workspace';

/**
 * The project page: the one top bar (with what waits on the owner and progress on its right),
 * the title block, the map bar, the map or the task list, and the one side panel beside them.
 * Pinned reports live in the Library's Pinned group; what waits on the owner lives in the Inbox.
 */
export function ProjectProgressPage() {
  const { projectId } = useParams();
  const { data, getProject, markProjectViewed } = useWorkspace();
  // The open task panel lives in the address (?task=<id>), so a task anywhere links to it.
  const [params, setParams] = useSearchParams();
  const taskParam = params.get('task');
  const openTask = useMemo(() => (taskParam ? { id: taskParam, seq: 0 } : undefined), [taskParam]);
  const taskParamRef = useRef(taskParam);
  taskParamRef.current = taskParam;
  const onTaskPanelChange = useCallback(
    (taskId: string | null, opts?: { dropDecision?: boolean }) => {
      if (taskId === taskParamRef.current && !opts?.dropDecision) return;
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (taskId) next.set('task', taskId);
          else next.delete('task');
          // One address change per click: a decision giving way goes in the same change
          if (opts?.dropDecision) next.delete('decision');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  // The map's view lives in the address (?view=list), so /projects/<id>/tasks can land on the
  // list; with none there, the map opens on the view kept for this project (Plan at first)
  const view = params.get('view') ?? undefined;
  const onViewChange = useCallback(
    (next: string) =>
      setParams(
        (prev) => {
          const nextParams = new URLSearchParams(prev);
          if (next !== DEFAULT_VIEW) nextParams.set('view', next);
          else nextParams.delete('view');
          return nextParams;
        },
        { replace: true },
      ),
    [setParams],
  );
  const roadmapRef = useRef<HTMLDivElement>(null);

  const project = projectId ? getProject(projectId) : undefined;
  const activeProjectId = project?.id;

  // The last-viewed time as it was when the owner arrived; marks are judged against it for
  // the whole visit, even once the visit itself has been saved.
  const seenAtEntry = useRef<{ id?: string; at?: string }>({});
  if (seenAtEntry.current.id !== activeProjectId) {
    seenAtEntry.current = { id: activeProjectId, at: project?.lastViewedAt };
  }

  // Record lastViewedAt when leaving the project or closing the tab (gap_07)
  // so any unseen-change indicators remain readable during the current visit.
  useEffect(() => {
    if (!activeProjectId) return;
    const onPageHide = () => markProjectViewed(activeProjectId);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      markProjectViewed(activeProjectId);
    };
  }, [activeProjectId, markProjectViewed]);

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

  const stages = data.stages
    .filter((s) => s.projectId === project.id)
    .sort((a, b) => a.order - b.order);
  const items = data.items.filter((i) => i.projectId === project.id);
  const docs = data.documents.filter((d) => d.projectId === project.id);
  const files = data.files.filter((f) => f.projectId === project.id);
  const decisions = data.decisions.filter((d) => d.projectId === project.id);
  // A parent project shows its sub-projects above instead, so it keeps the map as before.
  // Projects with recorded deployment stages (or direct ?view=deployments navigation) also open the map.
  // Reports alone are not drawn on the map (they sit under phases), so they don't keep it either.
  const hasRecordedDeployments = (project.deployments?.length ?? 0) > 0;
  const nothingOnMap =
    stages.length === 0 &&
    items.length === 0 &&
    decisions.length === 0 &&
    !hasRecordedDeployments &&
    view !== 'deployments' &&
    !data.projects.some(
      (p) => p.parentProjectId === project.id && p.id !== project.id && !p.archivedAt,
    );

  // What changed since the last visit stays marked for the whole visit: the last-viewed
  // time is only saved when the owner leaves the page.
  const seenAt = seenAtEntry.current.at;
  const projectAtEntry = { ...project, lastViewedAt: seenAt };
  const changes = computeChangesSince({
    lastViewedAt: seenAt,
    documents: docs,
    items,
    decisions,
  });
  const changedItemIds = new Set(changes.updatedItems.map((i) => i.id));
  const changedDecisionIds = new Set(changes.updatedDecisions.map((d) => d.id));
  const changedDocIds = new Set(
    docs.filter((d) => isReportChanged(d, projectAtEntry)).map((d) => d.id),
  );

  return (
    <div>
      <ProjectHeader project={project} />

      <div className={`${PAGE_COLUMN} space-y-6 py-6`}>
        {/* A parent project's sub-projects side by side; nothing for other projects */}
        <ChildTracks projectId={project.id} />
        {/* Nothing to draw yet: one quiet line instead of an empty map with controls */}
        {nothingOnMap ? (
          <>
            <div className="ph-panel px-4 py-3" data-project-empty>
              <EmptyLine icon={<ListTodo className="h-4 w-4" />} text="No tasks yet" />
            </div>
            {/* Reports with no tasks yet: they are the project's content, one line each */}
            {docs.length > 0 && (
              <div data-project-reports="">
                <LibraryReports view="list" docs={docs} project={project} />
              </div>
            )}
          </>
        ) : (
        /* Sensecape-Inspired Multilevel Roadmap (Canvas | Hierarchy, L1/L2/L3 Semantic Zoom) */
        <div ref={roadmapRef}>
          <SensecapeRoadmap
            key={project.id}
            project={project}
            stages={stages}
            items={items}
            documents={docs}
            decisions={decisions}
            files={files}
            changedSince={seenAt}
            changedItemIds={changedItemIds}
            changedDocIds={changedDocIds}
            changedDecisionIds={changedDecisionIds}
            openTask={openTask}
            onTaskPanelChange={onTaskPanelChange}
            view={view}
            onViewChange={onViewChange}
          />
        </div>
        )}
      </div>
    </div>
  );
}
