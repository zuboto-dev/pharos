import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Search, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import { onboardingTour, useOnboardingTour } from '../state/onboardingTour';
import { useWorkspace } from '../state/workspace';

interface TourStepSpec {
  id: string;
  label: string;
  title: string;
  body: string;
  hint: string;
  route: (projectId: string | null) => string;
  selectors: string[];
}

const TOUR_STEPS: ReadonlyArray<TourStepSpec> = [
  {
    id: 'portfolio',
    label: 'Portfolio',
    title: 'Every project, one calm view',
    body: 'Your agents publish phases, briefs, and decisions here automatically. Pinned projects stay at the top of the sidebar; blue dots mark unread briefs and amber badges mark items waiting on you.',
    hint: 'Click any project row to open its live map, or press Next to tour one now.',
    route: () => '/',
    selectors: ['[data-portfolio-project]', '[data-sidebar]', 'main h1'],
  },
  {
    id: 'plan',
    label: 'Plan',
    title: 'See the whole plan at a glance',
    body: 'Phases flow left-to-right with active work front-and-center. Completed prior stages auto-fold into a compact left-edge history stack, and clicking any phase or task drills straight into dependencies.',
    hint: 'Click a phase header to drill into tasks, or switch views (List, Timeline, Workflow) in the map bar.',
    route: (pid) => (pid ? `/projects/${pid}` : '/'),
    selectors: ['[data-map-phase]', '.map-plane', '[data-project-empty]', 'main'],
  },
  {
    id: 'library',
    label: 'Library',
    title: 'Visual briefs instead of chat walls',
    body: 'Long findings arrive as structured visual reports with diagrams and attached source files. Pin key reports, reorder your shortlist, filter by topic, and bulk-archive older briefs as work accumulates.',
    hint: 'Use Cards, Compact list, or Sources — every report stays searchable even after archiving.',
    route: (pid) => (pid ? `/projects/${pid}/docs` : '/'),
    selectors: ['[data-library-tools]', '[data-library-group="pinned"]', '[data-library-item]', 'main'],
  },
  {
    id: 'inbox',
    label: 'Inbox',
    title: 'Decide once, unblock every agent',
    body: 'Whenever an agent needs your call, it posts a structured Decision card here alongside owner-addressed comments and new briefs. Choosing an option records your decision for every connected agent.',
    hint: 'Click any decision row to inspect options and supporting evidence side-by-side.',
    route: () => '/inbox',
    selectors: ['[data-decision-row]', '[data-count="waiting"]', '[data-inbox-empty]', 'main h1'],
  },
  {
    id: 'finder',
    label: 'Find & Pick',
    title: 'Jump anywhere or cite anything',
    body: 'Press ⌘K anytime to search across every project, task, comment, and full report body. Use ⌘⇧X (Pick on screen) to click any card or report section and copy a structured reference back to your agent.',
    hint: 'Try opening ⌘K right now, or replay this tour anytime from Guides.',
    route: () => '/',
    selectors: ['[data-sidebar]', 'header', 'main'],
  },
];

interface HighlightBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findSpotlightBox(selectors: readonly string[]): HighlightBox | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) continue;
    // Clamp softly to viewport so the highlight ring stays cleanly visible
    const pad = 4;
    const top = Math.max(4, rect.top - pad);
    const left = Math.max(4, rect.left - pad);
    const right = Math.min(window.innerWidth - 4, rect.right + pad);
    const bottom = Math.min(window.innerHeight - 4, rect.bottom + pad);
    if (right - left < 16 || bottom - top < 16) continue;
    return { top, left, width: right - left, height: bottom - top };
  }
  return null;
}

/**
 * Calm, non-blocking Swiss interactive spotlight tour across live Pharos screens.
 * Never locks or dims interaction with the underlying page so the user can click and explore
 * real projects while stepping through the 5 core workflows.
 */
export function InteractiveTour({ onOpenFinder }: { onOpenFinder?: () => void }) {
  const tour = useOnboardingTour();
  const { data, exampleProjectId, samplesHidden, setSamplesHidden } = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const [spotlight, setSpotlight] = useState<HighlightBox | null>(null);
  const prevStepRef = useRef(tour.stepIndex);
  const locationPathRef = useRef(location.pathname);
  locationPathRef.current = location.pathname;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const direction: 'fwd' | 'back' = tour.stepIndex < prevStepRef.current ? 'back' : 'fwd';
  useEffect(() => {
    prevStepRef.current = tour.stepIndex;
  }, [tour.stepIndex]);

  const tourProjectId = useMemo(() => {
    if (tour.projectId && data.projects.some((p) => p.id === tour.projectId)) {
      return tour.projectId;
    }
    const own = data.projects.find((p) => !p.isSample && !p.archivedAt);
    if (own) return own.id;
    return exampleProjectId ?? data.projects[0]?.id ?? null;
  }, [data.projects, exampleProjectId, tour.projectId]);

  const step = TOUR_STEPS[tour.stepIndex] ?? TOUR_STEPS[0]!;

  // Ensure a project is visible to tour at most once per tour activation (avoids retry loops if persistence fails)
  const revealedForTourRef = useRef(false);
  useEffect(() => {
    if (!tour.active) {
      revealedForTourRef.current = false;
      return;
    }
    if (revealedForTourRef.current) return;
    const hasOwn = data.projects.some((p) => !p.isSample && !p.archivedAt);
    if (!hasOwn && samplesHidden && exampleProjectId) {
      revealedForTourRef.current = true;
      setSamplesHidden(false);
    }
  }, [data.projects, exampleProjectId, samplesHidden, setSamplesHidden, tour.active]);

  // Navigate to the current tour step's real route ONLY when the tour activates or step changes
  // (never hijack manual user navigation if they click a project or report while exploring).
  useEffect(() => {
    if (!tour.active) return;
    const targetRoute = (TOUR_STEPS[tour.stepIndex] ?? TOUR_STEPS[0]!).route(tourProjectId);
    if (locationPathRef.current !== targetRoute) {
      void navigateRef.current(targetRoute);
    }
  }, [tour.active, tour.stepIndex, tourProjectId]);

  // Measure and follow the highlighted DOM element smoothly
  useEffect(() => {
    if (!tour.active) {
      setSpotlight(null);
      return;
    }
    const update = () => setSpotlight(findSpotlightBox(step.selectors));
    update();
    const t1 = window.setTimeout(update, 120);
    const t2 = window.setTimeout(update, 350);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [location.pathname, step.selectors, tour.active, tour.stepIndex]);

  // Keyboard navigation while tour is open (Esc closes, Left/Right step unless typing)
  useEffect(() => {
    if (!tour.active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onboardingTour.close(true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onboardingTour.next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onboardingTour.prev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tour.active]);

  if (!tour.active) return null;

  const isFirst = tour.stepIndex === 0;
  const isLast = tour.stepIndex === TOUR_STEPS.length - 1;

  return (
    <>
      {spotlight && (
        <div
          aria-hidden="true"
          data-tour-spotlight={step.id}
          className="ph-tour-spotlight pointer-events-none fixed z-40 rounded-box border-2"
          style={{
            transform: `translate3d(${spotlight.left}px, ${spotlight.top}px, 0)`,
            width: spotlight.width,
            height: spotlight.height,
            borderColor: 'var(--accent)',
          }}
        />
      )}

      <aside
        role="dialog"
        aria-modal="false"
        aria-label={`Pharos tour: ${step.title}`}
        data-onboarding-tour=""
        data-tour-step={step.id}
        className="ph-pop ph-tour-card fixed right-6 bottom-6 z-50 w-96 max-w-full rounded-box border p-5"
        style={{
          borderColor: 'var(--ink)',
          background: 'var(--card)',
          color: 'var(--ink)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="tabular text-small font-semibold" style={{ color: 'var(--accent)' }}>
            Interactive tour · {tour.stepIndex + 1} / {TOUR_STEPS.length}
          </div>
          <button
            type="button"
            onClick={() => onboardingTour.close(true)}
            aria-label="Close tour"
            title="Close tour (Esc)"
            data-tour-close=""
            className="ph-icon-btn ph-press ghost h-6 w-6 px-0"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div
          key={step.id}
          className={direction === 'back' ? 'ph-tour-step-back' : 'ph-tour-step-fwd'}
        >
          <div className="mt-3 min-w-0">
            <h2 className="text-lead font-bold" style={{ color: 'var(--ink)' }}>
              {step.title}
            </h2>
            <p className="mt-1.5 text-body leading-relaxed" style={{ color: 'var(--mute)' }}>
              {step.body}
            </p>
            <p className="mt-2 text-small" style={{ color: 'var(--faint)' }}>
              {step.hint}
            </p>
          </div>

          {step.id === 'finder' && onOpenFinder && (
            <div className="mt-3">
              <button
                type="button"
                data-tour-try-finder=""
                onClick={() => onOpenFinder()}
                className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold hover:border-[var(--ink)]"
                style={{ borderColor: 'var(--line-control)', color: 'var(--ink)' }}
              >
                <Search className="h-3 w-3" aria-hidden="true" />
                Try ⌘K Search now
              </button>
            </div>
          )}
        </div>

        {/* Clickable step segments (28px hit target wrapping a crisp 4px Swiss hairline bar) */}
        <div
          className="mt-2 flex items-center gap-1"
          role="tablist"
          aria-label="Tour steps"
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              e.stopPropagation();
              const delta = e.key === 'ArrowRight' ? 1 : -1;
              const nextIdx = (tour.stepIndex + delta + TOUR_STEPS.length) % TOUR_STEPS.length;
              onboardingTour.goTo(nextIdx);
              const tabs = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
              tabs[nextIdx]?.focus();
            }
          }}
        >
          {TOUR_STEPS.map((s, idx) => {
            const active = idx === tour.stepIndex;
            const done = idx < tour.stepIndex;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                aria-label={`Step ${idx + 1}: ${s.label}`}
                title={`${idx + 1}. ${s.label}`}
                onClick={() => onboardingTour.goTo(idx)}
                className="ph-press flex h-ctl-sm flex-1 cursor-pointer items-center focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                <span
                  className="block h-1 w-full"
                  style={{
                    background: active
                      ? 'var(--accent)'
                      : done
                        ? 'var(--ink)'
                        : 'var(--line-strong)',
                  }}
                />
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--line)' }}>
          <button
            type="button"
            data-tour-skip=""
            onClick={() => onboardingTour.close(true)}
            className="ph-press cursor-pointer rounded-ctl px-2 py-1 text-small font-semibold hover:bg-[var(--surface-2)]"
            style={{ color: 'var(--mute)' }}
          >
            Skip tour
          </button>
          <div className="flex items-center gap-2">
            {!isFirst && (
              <button
                type="button"
                data-tour-prev=""
                onClick={() => onboardingTour.prev()}
                className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold hover:border-[var(--ink)]"
                style={{ borderColor: 'var(--line-control)', color: 'var(--ink)' }}
              >
                <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                Back
              </button>
            )}
            <button
              type="button"
              data-tour-next=""
              onClick={() => onboardingTour.next()}
              className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl px-3 text-small font-semibold hover:opacity-90"
              style={{ background: 'var(--ink)', color: 'var(--bg)' }}
            >
              {isLast ? (
                <>
                  <Check className="h-3 w-3" aria-hidden="true" />
                  Finish tour
                </>
              ) : (
                <>
                  Next
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
