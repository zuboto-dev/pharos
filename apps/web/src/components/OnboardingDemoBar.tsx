import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Compass, Play, Plug, Sparkles, X } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { INITIAL_WORKSPACE } from '../data/fixtures';
import { buildDemoWorkspaceWithProject, DEMO_PROJECT_ID } from '../lib/onboardingDemo';
import { FIRST_SCREEN_KEY } from './FirstRunPanel';
import { onboardingTour } from '../state/onboardingTour';
import { useWorkspace } from '../state/workspace';

const DEMO_SESSION_KEY = 'pharos-onboarding-demo-bar';
type DemoStage = 'connected' | 'local' | 'arrived' | 'tour';

/**
 * Isolated onboarding review simulator bar.
 * ONLY rendered when explicitly activated via `?demo=onboarding` (persisted in sessionStorage
 * across route transitions during review, never rendered in normal production usage).
 */
export function OnboardingDemoBar({ sidebarPinned = false }: { sidebarPinned?: boolean }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const {
    connectionMode,
    editWorkspace,
    refreshWorkspace,
    setDemoSandbox,
    setSamplesHidden,
    setSimulatedAgentConnection,
    setSimulatedLocalAgents,
  } = useWorkspace();

  const [enabled, setEnabled] = useState(() => {
    try {
      return (
        params.get('demo') === 'onboarding' ||
        window.sessionStorage.getItem(DEMO_SESSION_KEY) === '1'
      );
    } catch {
      return params.get('demo') === 'onboarding';
    }
  });
  const [stage, setStage] = useState<DemoStage>('connected');
  const initializedRef = useRef(false);

  const seedSampleOnlyWorkspace = useCallback(() => {
    setDemoSandbox(true);
    try {
      window.localStorage.setItem(FIRST_SCREEN_KEY, 'shown');
    } catch {
      // Ignore storage errors
    }
    setSamplesHidden(true);
    editWorkspace(() => {
      const sampleIds = new Set(
        INITIAL_WORKSPACE.projects.filter((p) => p.isSample).map((p) => p.id),
      );
      return {
        projects: INITIAL_WORKSPACE.projects.filter((p) => sampleIds.has(p.id)),
        stages: INITIAL_WORKSPACE.stages.filter((s) => sampleIds.has(s.projectId)),
        items: INITIAL_WORKSPACE.items.filter((i) => sampleIds.has(i.projectId)),
        documents: INITIAL_WORKSPACE.documents.filter((d) => sampleIds.has(d.projectId)),
        decisions: INITIAL_WORKSPACE.decisions.filter((d) => sampleIds.has(d.projectId)),
        files: INITIAL_WORKSPACE.files.filter((f) => sampleIds.has(f.projectId)),
        requests: INITIAL_WORKSPACE.requests.filter((r) => sampleIds.has(r.projectId)),
      };
    });
  }, [editWorkspace, setDemoSandbox, setSamplesHidden]);

  const enterConnectedDefault = useCallback(() => {
    onboardingTour.close(false);
    seedSampleOnlyWorkspace();
    setSimulatedLocalAgents({
      available: true,
      detected: ['antigravity', 'claude', 'codex'],
      configured: ['antigravity', 'claude', 'codex'],
    });
    setSimulatedAgentConnection(new Date().toISOString(), 'antigravity');
    setStage('connected');
  }, [seedSampleOnlyWorkspace, setSimulatedAgentConnection, setSimulatedLocalAgents]);

  useEffect(() => {
    if (params.get('demo') === 'onboarding') {
      setEnabled(true);
      try {
        window.sessionStorage.setItem(DEMO_SESSION_KEY, '1');
      } catch {
        // Ignore storage error
      }
    }
  }, [params]);

  useEffect(() => {
    if (!enabled || initializedRef.current) return;
    initializedRef.current = true;
    enterConnectedDefault();
  }, [enabled, enterConnectedDefault]);

  if (!enabled) return null;

  const showConnectedDefault = () => {
    enterConnectedDefault();
    void navigate('/');
  };

  const showLocalOneClick = () => {
    onboardingTour.close(false);
    seedSampleOnlyWorkspace();
    setSimulatedAgentConnection(null, null);
    setSimulatedLocalAgents({
      available: true,
      detected: ['antigravity', 'claude', 'codex'],
      configured: [],
    });
    setStage('local');
    void navigate('/');
  };

  const simulateFirstProject = () => {
    onboardingTour.close(false);
    setDemoSandbox(true);
    setSimulatedAgentConnection(new Date().toISOString(), 'antigravity');
    setSimulatedLocalAgents({
      available: true,
      detected: ['antigravity', 'claude', 'codex'],
      configured: ['antigravity', 'claude', 'codex'],
    });
    try {
      // Simulate opening Pharos for the very first time when the agent already set up the project!
      window.localStorage.removeItem(FIRST_SCREEN_KEY);
    } catch {
      // Ignore
    }
    editWorkspace((prev) => buildDemoWorkspaceWithProject(prev));
    setStage('arrived');
    void navigate('/');
  };

  const launchTour = () => {
    setDemoSandbox(true);
    if (stage === 'local' || stage === 'connected') {
      editWorkspace((prev) =>
        prev.projects.some((p) => !p.isSample) ? prev : buildDemoWorkspaceWithProject(prev),
      );
    }
    setStage('tour');
    onboardingTour.start(DEMO_PROJECT_ID);
  };

  const dismissBar = () => {
    onboardingTour.close(false);
    try {
      window.sessionStorage.removeItem(DEMO_SESSION_KEY);
    } catch {
      // Ignore
    }
    initializedRef.current = false;
    setDemoSandbox(false);
    setSimulatedAgentConnection(null, null);
    setSimulatedLocalAgents({ available: false, detected: [], configured: [] });
    setEnabled(false);
    if (connectionMode === 'server') {
      void refreshWorkspace();
    }
    if (params.get('demo')) {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('demo');
          return next;
        },
        { replace: true },
      );
    }
  };

  const btnStyle = (active: boolean) =>
    active
      ? { background: 'var(--ink)', color: 'var(--bg)', borderColor: 'var(--ink)' }
      : { background: 'var(--bg)', color: 'var(--ink)', borderColor: 'var(--line-control)' };

  return (
    <div
      role="region"
      aria-label="Onboarding demo controls"
      data-onboarding-demo-bar=""
      className={`ph-pop fixed bottom-5 z-50 flex flex-wrap items-center gap-1.5 rounded-box border px-3 py-2 text-small ${
        sidebarPinned ? 'left-65' : 'left-5'
      }`}
      style={{
        borderColor: 'var(--ink)',
        background: 'var(--card)',
        color: 'var(--ink)',
      }}
    >
      <span className="inline-flex items-center gap-1 pr-1 font-semibold" style={{ color: 'var(--accent)' }}>
        <Play className="h-3 w-3" aria-hidden="true" />
        Demo
      </span>
      <button
        type="button"
        data-demo-step="connected"
        onClick={showConnectedDefault}
        className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-semibold"
        style={btnStyle(stage === 'connected')}
      >
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        1. Connected (default)
      </button>
      <button
        type="button"
        data-demo-step="local"
        onClick={showLocalOneClick}
        className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-semibold"
        style={btnStyle(stage === 'local')}
      >
        <Plug className="h-3 w-3" aria-hidden="true" />
        2. 1-Click local connect
      </button>
      <button
        type="button"
        data-demo-step="arrived"
        onClick={simulateFirstProject}
        className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-semibold"
        style={btnStyle(stage === 'arrived')}
      >
        <Sparkles className="h-3 w-3" aria-hidden="true" />
        3. First brief lands
      </button>
      <button
        type="button"
        data-demo-step="tour"
        onClick={launchTour}
        className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-semibold"
        style={btnStyle(stage === 'tour')}
      >
        <Compass className="h-3 w-3" aria-hidden="true" />
        4. Interactive tour
      </button>
      <button
        type="button"
        onClick={dismissBar}
        aria-label="Hide demo controls"
        title="Hide demo controls"
        className="ph-icon-btn ph-press ghost h-6 w-6 px-0"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
