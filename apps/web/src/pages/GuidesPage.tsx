import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Compass,
  Copy,
  Crosshair,
  Eye,
  Link2,
  Play,
  Plug,
  Search,
  X,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import {
  ExampleVideoModal,
  WALKTHROUGH_LIBRARY,
  type WalkthroughId,
} from '../components/ExampleVideoModal';
import { CopyBlock, FIRST_PROJECT_PROMPT } from '../components/FirstRunPanel';
import {
  ProjectStatusLegend,
  TaskMarksLegend,
  TaskStatusLegend,
} from '../components/MarkLegends';
import { MorePage, MoreRow, MoreSection } from '../components/MorePage';
import { onboardingTour } from '../state/onboardingTour';
import { useWorkspace } from '../state/workspace';

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((k) => (
        <kbd
          key={k}
          className="tabular inline-grid h-6 min-w-6 place-items-center rounded-ctl border px-1.5 text-small font-semibold"
          style={{ borderColor: 'var(--line-strong)', background: 'var(--surface-2)', color: 'var(--ink)' }}
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}

/** How to use Pharos, from what the app already has: its keys, the first prompt, its marks. */
export function GuidesPage() {
  const { exampleProjectId, setSamplesHidden } = useWorkspace();
  const navigate = useNavigate();
  const [videoOpen, setVideoOpen] = useState(false);
  const [videoRole, setVideoRole] = useState<WalkthroughId>('overview');

  const openWalkthrough = (id: WalkthroughId) => {
    setVideoRole(id);
    setVideoOpen(true);
  };

  return (
    <MorePage title="Guides">
      <MoreSection title="Keyboard">
        <MoreRow
          icon={<Search className="h-4 w-4" />}
          label="Find anything"
          value={<Keys keys={['⌘', 'K']} />}
          dataAttrs={{ 'data-guide': 'find' }}
        />
        <MoreRow
          icon={<Crosshair className="h-4 w-4" />}
          label="Pick on screen to copy a reference"
          value={<Keys keys={['⌘', '⇧', 'X']} />}
          dataAttrs={{ 'data-guide': 'pick', 'data-copy-icon': 'pick' }}
        />
        <MoreRow
          icon={<Copy className="h-4 w-4" />}
          label="Copy reference (place, state, ID, link)"
          value={<span className="text-small" style={{ color: 'var(--mute)' }}>1 click on any card or header</span>}
          dataAttrs={{ 'data-guide': 'copy-reference', 'data-copy-icon': 'copy' }}
        />
        <MoreRow
          icon={<Link2 className="h-4 w-4" />}
          label="Copy report link (URL only)"
          value={<span className="text-small" style={{ color: 'var(--mute)' }}>Report top bar</span>}
          dataAttrs={{ 'data-guide': 'copy-link', 'data-copy-icon': 'link' }}
        />
        <MoreRow
          icon={<X className="h-4 w-4" />}
          label="Stop or close"
          value={<Keys keys={['Esc']} />}
          dataAttrs={{ 'data-guide': 'escape' }}
        />
      </MoreSection>

      <MoreSection title="Start a project">
        <div className="py-3">
          <CopyBlock text={FIRST_PROJECT_PROMPT} where="Paste into your agent" label="Copy" />
        </div>
        <MoreRow
          icon={<Plug className="h-4 w-4" />}
          label="Connect an agent"
          value="Antigravity, Claude Code, Codex, Cursor, Claude Desktop"
          actions={
            <Link
              to="/settings#connect"
              title="Open Settings: connect an agent"
              aria-label="Open Settings: connect an agent"
              className="ph-icon-btn"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          }
        />
        <MoreRow
          icon={<BookOpen className="h-4 w-4" />}
          label="Onboarding & setup guide"
          value="Revisit the full Start with Pharos setup screen anytime"
          dataAttrs={{ 'data-guide': 'onboarding' }}
          actions={
            <Link
              to="/onboarding"
              title="Open onboarding page"
              aria-label="Open onboarding page"
              className="ph-icon-btn ph-press"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          }
        />
        <MoreRow
          icon={<Play className="h-4 w-4" />}
          label="Example usage walkthrough videos"
          value="4 calm 21s clips: Overview, Builders, Researchers, and Founders & Consultants"
          dataAttrs={{ 'data-guide': 'video' }}
          actions={
            <button
              type="button"
              data-watch-example-video=""
              title="Watch 21s example usage"
              aria-label="Watch 21s example usage"
              className="ph-icon-btn ph-press"
              onClick={() => openWalkthrough('overview')}
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          }
        />
        <MoreRow
          icon={<Compass className="h-4 w-4" />}
          label="Interactive product tour"
          value="5-step guided walkthrough across Portfolio, Plan, Library, Inbox, and ⌘K"
          dataAttrs={{ 'data-guide': 'tour' }}
          actions={
            <button
              type="button"
              data-tour-start=""
              title="Start interactive tour"
              aria-label="Start interactive tour"
              className="ph-icon-btn ph-press"
              onClick={() => onboardingTour.start()}
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          }
        />
        {exampleProjectId && (
          <MoreRow
            icon={<Eye className="h-4 w-4" />}
            label="An example project"
            value="Explore a starter project and visual brief"
            actions={
              <button
                type="button"
                title="Look at an example"
                aria-label="Look at an example"
                className="ph-icon-btn"
                onClick={() => {
                  setSamplesHidden(false);
                  void navigate(`/projects/${exampleProjectId}`);
                }}
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
          />
        )}
      </MoreSection>

      <section aria-label="Example usage walkthrough library" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="ph-heading text-lead">Example usage walkthroughs</h2>
          <span className="text-small" style={{ color: 'var(--mute)' }}>
            21s silent clips · switch roles anytime inside the player
          </span>
        </div>
        <div
          className="grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-2"
          style={{ borderColor: 'var(--line)' }}
          data-walkthrough-library=""
        >
          {WALKTHROUGH_LIBRARY.map((entry) => (
            <button
              key={entry.id}
              type="button"
              data-watch-role-video={entry.id}
              onClick={() => openWalkthrough(entry.id)}
              className="ph-panel ph-press group flex cursor-pointer items-center gap-3 p-3 text-left hover:border-[var(--ink)]"
            >
              <div
                className="relative w-28 shrink-0 overflow-hidden rounded-ctl border"
                style={{ borderColor: 'var(--line)', background: 'var(--ink)' }}
              >
                <img
                  src={entry.poster}
                  alt={`Preview of ${entry.role} 21-second walkthrough`}
                  className="block aspect-video w-full object-cover opacity-90 transition-opacity duration-200 group-hover:opacity-100"
                />
                <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
                  <span
                    className="grid h-7 w-7 place-items-center rounded-ctl"
                    style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                  </span>
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-body font-semibold" style={{ color: 'var(--ink)' }}>
                    {entry.role}
                  </span>
                  <span className="tabular shrink-0 text-small" style={{ color: 'var(--faint)' }}>
                    {entry.durationLabel}
                  </span>
                </div>
                <div className="mt-0.5 line-clamp-2 text-small" style={{ color: 'var(--mute)' }}>
                  {entry.subtitle}
                </div>
              </div>
            </button>
          ))}
        </div>
      </section>

      <section aria-label="What the marks mean" className="space-y-3">
        <h2 className="ph-heading text-lead">What the marks mean</h2>
        <div
          className="grid grid-cols-1 gap-6 border-t pt-4 md:grid-cols-3"
          style={{ borderColor: 'var(--line)' }}
        >
          {/* Each legend in its own box, so none draws the rule meant to sit between legends */}
          <div>
            <ProjectStatusLegend />
          </div>
          <div>
            <TaskStatusLegend />
          </div>
          <div>
            <TaskMarksLegend />
          </div>
        </div>
      </section>
      <ExampleVideoModal
        open={videoOpen}
        onClose={() => setVideoOpen(false)}
        onStartTour={() => onboardingTour.start()}
        initialWalkthroughId={videoRole}
      />
    </MorePage>
  );
}
