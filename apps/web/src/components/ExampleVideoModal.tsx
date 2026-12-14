import { useEffect, useRef, useState } from 'react';
import { Compass, Play, X } from 'lucide-react';

export interface VideoChapter {
  id: string;
  label: string;
  time: number;
  timeLabel: string;
}

export const WALKTHROUGH_CHAPTERS: ReadonlyArray<VideoChapter> = [
  { id: 'kickoff', label: '1. Kick off from chat', time: 0, timeLabel: '0:00' },
  { id: 'brief', label: '2. Visual briefs', time: 7, timeLabel: '0:07' },
  { id: 'decide', label: '3. Decide & cite', time: 14, timeLabel: '0:14' },
];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])';

/**
 * Clean centered modal player for the 21-second Pharos example usage walkthrough.
 * Moves focus into the dialog, traps Tab navigation while open, restores focus on close,
 * supports chapter jumping, Escape dismissal, and seamless handoff to the live interactive tour.
 */
export function ExampleVideoModal({
  open,
  onClose,
  onStartTour,
}: {
  open: boolean;
  onClose: () => void;
  onStartTour?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [activeChapter, setActiveChapter] = useState(0);

  useEffect(() => {
    if (!open) return;
    setActiveChapter(0);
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
  }, [open]);

  if (!open) return null;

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
    const idx = t >= 14 ? 2 : t >= 7 ? 1 : 0;
    setActiveChapter((prev) => (prev === idx ? prev : idx));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pharos example usage walkthrough"
      data-example-video-modal=""
      className="ph-modal-backdrop fixed inset-0 z-50 grid place-items-center p-4"
      style={{ background: 'color-mix(in srgb, var(--ink) 45%, transparent)' }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="ph-modal-in ph-pop w-full max-w-4xl rounded-box border p-5"
        style={{ borderColor: 'var(--ink)', background: 'var(--card)', color: 'var(--ink)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lead font-bold" style={{ color: 'var(--ink)' }}>
              Example usage · 21s walkthrough
            </h2>
            <p className="mt-0.5 text-small" style={{ color: 'var(--mute)' }}>
              One prompt in chat becomes a live plan, a visual brief, and a 1-click Inbox decision.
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
          className="mt-4 overflow-hidden rounded-ctl border"
          style={{ borderColor: 'var(--line)', background: 'var(--ink)' }}
        >
          <video
            ref={videoRef}
            src="/onboarding-walkthrough.mp4"
            poster="/onboarding-walkthrough-poster.webp"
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
            {WALKTHROUGH_CHAPTERS.map((ch, idx) => {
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
