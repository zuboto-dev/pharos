import { useEffect, useRef, useState } from 'react';
import { Compass, Play, X } from 'lucide-react';

export interface VideoChapter {
  id: string;
  label: string;
  time: number;
  timeLabel: string;
}

export type WalkthroughId = 'overview' | 'builders' | 'researchers' | 'founders';

export interface WalkthroughEntry {
  id: WalkthroughId;
  role: string;
  title: string;
  durationLabel: string;
  subtitle: string;
  src: string;
  poster: string;
  chapters: ReadonlyArray<VideoChapter>;
}

export const WALKTHROUGH_CHAPTERS: ReadonlyArray<VideoChapter> = [
  { id: 'kickoff', label: '1. Kick off from chat', time: 0, timeLabel: '0:00' },
  { id: 'brief', label: '2. Visual briefs', time: 7, timeLabel: '0:07' },
  { id: 'decide', label: '3. Decide & cite', time: 14, timeLabel: '0:14' },
];

export const WALKTHROUGH_LIBRARY: ReadonlyArray<WalkthroughEntry> = [
  {
    id: 'overview',
    role: 'Overview',
    title: 'Example usage · 21s walkthrough',
    durationLabel: '21s',
    subtitle: 'One prompt in chat becomes a live plan, a visual brief, and a 1-click Inbox decision.',
    src: '/onboarding-walkthrough.mp4',
    poster: '/onboarding-walkthrough-poster.webp',
    chapters: WALKTHROUGH_CHAPTERS,
  },
  {
    id: 'builders',
    role: 'Builders',
    title: 'Builders · 21s walkthrough',
    durationLabel: '21s',
    subtitle:
      'Claim tasks with peer-review gates, track deployments live, and lint briefs with pharos check.',
    src: '/walkthrough-builders.mp4',
    poster: '/walkthrough-builders-poster.webp',
    chapters: [
      { id: 'review', label: '1. Claim & peer review', time: 0, timeLabel: '0:00' },
      { id: 'deploy', label: '2. Deployment pipeline', time: 7, timeLabel: '0:07' },
      { id: 'check', label: '3. CLI visual check', time: 14, timeLabel: '0:14' },
    ],
  },
  {
    id: 'researchers',
    role: 'Researchers',
    title: 'Researchers · 21s walkthrough',
    durationLabel: '21s',
    subtitle:
      'Attach source files by topic, toggle Chart / Table / Sources, and hover plain-English term notes.',
    src: '/walkthrough-researchers.mp4',
    poster: '/walkthrough-researchers-poster.webp',
    chapters: [
      { id: 'sources', label: '1. Attach source proof', time: 0, timeLabel: '0:00' },
      { id: 'switcher', label: '2. Chart / Table / Sources', time: 7, timeLabel: '0:07' },
      { id: 'terms', label: '3. Plain-English terms', time: 14, timeLabel: '0:14' },
    ],
  },
  {
    id: 'founders',
    role: 'Founders & Consultants',
    title: 'Founders & Consultants · 21s walkthrough',
    durationLabel: '21s',
    subtitle:
      'Scan Portfolio pulse in 10 seconds, compare Decision Audit options, and approve in 1 click.',
    src: '/walkthrough-founders.mp4',
    poster: '/walkthrough-founders-poster.webp',
    chapters: [
      { id: 'pulse', label: '1. Portfolio pulse', time: 0, timeLabel: '0:00' },
      { id: 'audit', label: '2. Decision Audit brief', time: 7, timeLabel: '0:07' },
      { id: 'signoff', label: '3. 1-click Inbox sign-off', time: 14, timeLabel: '0:14' },
    ],
  },
];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])';

function ExampleVideoDialog({
  initialWalkthroughId,
  onClose,
  onStartTour,
}: {
  initialWalkthroughId: WalkthroughId;
  onClose: () => void;
  onStartTour?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [activeId, setActiveId] = useState<WalkthroughId>(initialWalkthroughId);
  const [activeChapter, setActiveChapter] = useState(0);

  const current =
    WALKTHROUGH_LIBRARY.find((entry) => entry.id === activeId) ?? WALKTHROUGH_LIBRARY[0]!;

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)];
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey) {
          if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previousFocus?.focus?.();
    };
  }, []);

  const selectWalkthrough = (id: WalkthroughId) => {
    if (id === activeId) return;
    setActiveId(id);
    setActiveChapter(0);
  };

  const seekChapter = (idx: number, seconds: number) => {
    setActiveChapter(idx);
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = seconds;
    void el.play().catch(() => undefined);
  };

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    const t = el.currentTime;
    let idx = 0;
    for (let i = current.chapters.length - 1; i >= 0; i--) {
      if (t >= current.chapters[i]!.time) {
        idx = i;
        break;
      }
    }
    setActiveChapter((prev) => (prev === idx ? prev : idx));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pharos example usage walkthrough"
      data-example-video-modal=""
      data-active-walkthrough={current.id}
      className="ph-modal-backdrop fixed inset-0 z-50 grid place-items-center p-4"
      style={{ background: 'color-mix(in srgb, var(--ink) 45%, transparent)' }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="ph-modal-in ph-pop ph-scroll max-h-full w-full max-w-4xl overflow-y-auto rounded-box border p-5"
        style={{ borderColor: 'var(--ink)', background: 'var(--card)', color: 'var(--ink)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lead font-bold" style={{ color: 'var(--ink)' }}>
              {current.title}
            </h2>
            <p className="mt-0.5 text-small" style={{ color: 'var(--mute)' }}>
              {current.subtitle}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close walkthrough video"
            title="Close (Esc)"
            className="ph-icon-btn ph-press shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          className="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-3"
          style={{ borderColor: 'var(--line)' }}
          role="group"
          aria-label="Walkthrough role"
        >
          {WALKTHROUGH_LIBRARY.map((entry) => {
            const active = entry.id === current.id;
            return (
              <button
                key={entry.id}
                type="button"
                data-walkthrough-role={entry.id}
                aria-pressed={active}
                onClick={() => selectWalkthrough(entry.id)}
                className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold"
                style={
                  active
                    ? { background: 'var(--ink)', color: 'var(--bg)', borderColor: 'var(--ink)' }
                    : {
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                        borderColor: 'var(--line-control)',
                      }
                }
              >
                <span>{entry.role}</span>
                <span className="tabular opacity-70">{entry.durationLabel}</span>
              </button>
            );
          })}
        </div>

        <div
          className="mt-3 overflow-hidden rounded-ctl border"
          style={{ borderColor: 'var(--line)', background: 'var(--ink)' }}
        >
          <video
            key={current.id}
            ref={videoRef}
            src={current.src}
            poster={current.poster}
            aria-label={current.title}
            controls
            autoPlay
            playsInline
            muted
            loop
            onTimeUpdate={handleTimeUpdate}
            className="block aspect-video w-full"
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Video chapters">
            {current.chapters.map((ch, idx) => {
              const active = idx === activeChapter;
              return (
                <button
                  key={ch.id}
                  type="button"
                  data-video-chapter={ch.id}
                  aria-pressed={active}
                  onClick={() => seekChapter(idx, ch.time)}
                  className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold"
                  style={
                    active
                      ? { background: 'var(--ink)', color: 'var(--bg)', borderColor: 'var(--ink)' }
                      : {
                          background: 'var(--bg)',
                          color: 'var(--ink)',
                          borderColor: 'var(--line-control)',
                        }
                  }
                >
                  <Play className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{ch.label}</span>
                  <span className="tabular opacity-70">{ch.timeLabel}</span>
                </button>
              );
            })}
          </div>

          {onStartTour && (
            <button
              type="button"
              data-video-start-tour=""
              onClick={() => {
                onClose();
                onStartTour();
              }}
              className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold hover:opacity-90"
              style={{ background: 'var(--accent)', color: 'var(--bg)' }}
            >
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              Try the interactive tour now
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Clean centered modal player for the Pharos example usage walkthrough library
 * (Overview, Builders, Researchers, and Founders & Consultants).
 * Mounts synchronously to the requested role on each open, traps Tab navigation,
 * restores focus on close, supports chapter jumping, Escape dismissal, and tour handoff.
 */
export function ExampleVideoModal({
  open,
  onClose,
  onStartTour,
  initialWalkthroughId = 'overview',
}: {
  open: boolean;
  onClose: () => void;
  onStartTour?: () => void;
  initialWalkthroughId?: WalkthroughId;
}) {
  if (!open) return null;
  return (
    <ExampleVideoDialog
      key={initialWalkthroughId}
      initialWalkthroughId={initialWalkthroughId}
      onClose={onClose}
      onStartTour={onStartTour}
    />
  );
}
