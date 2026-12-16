import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-react';

export interface ViewerImage {
  src: string;
  alt: string;
}

/** Largest picture address accepted from a report (about 8 MB of picture data). */
export const MAX_VIEWER_SRC = 11_500_000;
const ALLOWED_SRC = /^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i;
const ALLOWED_FILE_SRC =
  /^\/api\/files\/[A-Za-z0-9._-]{1,128}\/content(?:\?[A-Za-z0-9._~&=%+-]{1,1024})?$/;

/** Only pictures carried inside the report itself (data: images) or same-origin Pharos file content routes. */
export function isViewerSrc(src: unknown): src is string {
  if (typeof src !== 'string' || src.length > MAX_VIEWER_SRC) return false;
  if (ALLOWED_SRC.test(src)) return true;
  return !src.includes('..') && ALLOWED_FILE_SRC.test(src);
}

const PAD = 56;
const MAX_SCALE = 6;

interface Size {
  w: number;
  h: number;
}

/**
 * A picture (from a report or a decision's attached files) shown over the whole window: fitted
 * first; a click, +, 1 or the zoom icon shows it at full size (100 %), the wheel or a pinch zooms
 * further, and dragging moves it; arrows step through the other pictures; Escape or the close
 * icon shuts it.
 */
export function ImageViewer({
  images,
  startIndex,
  onClose,
}: {
  images: ViewerImage[];
  startIndex: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(startIndex);
  const [measured, setMeasured] = useState<(Size & { index: number }) | null>(null);
  const [view, setView] = useState<Size>(() => ({
    w: typeof window === 'undefined' ? 1200 : window.innerWidth,
    h: typeof window === 'undefined' ? 800 : window.innerHeight,
  }));
  const [scale, setScale] = useState<number | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(
    null,
  );

  const image = images[index]!;
  const natural: Size | null = measured && measured.index === index ? measured : null;
  const setNatural = useCallback((size: Size) => setMeasured({ ...size, index }), [index]);
  const isVector = /^data:image\/svg\+xml/i.test(image.src);
  const many = images.length > 1;

  const fit = natural
    ? Math.min(
        isVector ? Infinity : 1,
        (view.w - PAD * 2) / natural.w,
        (view.h - PAD * 2) / natural.h,
      )
    : 1;
  const current = scale ?? fit;
  const zoomed = current > fit + 0.001;
  // A picture shrunk to fit zooms to its full size (100 %) first; a small one doubles
  const closer = fit < 0.999 ? 1 : fit * 2;
  const zoomInLabel = fit < 0.999 ? 'Zoom to full size' : 'Zoom in';

  useEffect(() => {
    const onResize = () => setView({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useLayoutEffect(() => {
    rootRef.current?.focus();
  }, []);

  // A new picture starts fitted again
  useEffect(() => {
    setScale(null);
    setOffset({ x: 0, y: 0 });
  }, [index]);

  const clampOffset = useCallback(
    (o: { x: number; y: number }, s: number) => {
      if (!natural) return { x: 0, y: 0 };
      const mx = Math.max(0, (natural.w * s - view.w) / 2 + PAD);
      const my = Math.max(0, (natural.h * s - view.h) / 2 + PAD);
      return { x: Math.min(mx, Math.max(-mx, o.x)), y: Math.min(my, Math.max(-my, o.y)) };
    },
    [natural, view],
  );

  /** Zoom to a scale keeping the point under the pointer (relative to the window centre) still. */
  const zoomTo = useCallback(
    (next: number, at?: { x: number; y: number }) => {
      const s = Math.min(Math.max(next, fit), Math.max(MAX_SCALE, fit));
      if (s <= fit + 0.001) {
        setScale(null);
        setOffset({ x: 0, y: 0 });
        return;
      }
      const p = at ?? { x: 0, y: 0 };
      const ratio = s / current;
      setScale(s);
      setOffset((o) => clampOffset({ x: p.x - (p.x - o.x) * ratio, y: p.y - (p.y - o.y) * ratio }, s));
    },
    [clampOffset, current, fit],
  );

  const step = useCallback(
    (dir: 1 | -1) => {
      if (!many) return;
      setIndex((i) => (i + dir + images.length) % images.length);
    },
    [images.length, many],
  );

  const close = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        step(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        step(-1);
      } else if (e.key === '+' || e.key === '=') {
        zoomTo(zoomed ? current * 1.5 : closer);
      } else if (e.key === '-') {
        zoomTo(current / 1.5);
      } else if (e.key === '0') {
        zoomTo(fit);
      } else if (e.key === '1') {
        zoomTo(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, closer, current, fit, step, zoomTo, zoomed]);

  // Wheel and trackpad pinch zoom around the pointer (needs a non-passive listener)
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
      zoomTo(current * factor, {
        x: e.clientX - window.innerWidth / 2,
        y: e.clientY - window.innerHeight / 2,
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [current, zoomTo]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    if (zoomed) setOffset(clampOffset({ x: d.ox + dx, y: d.oy + dy }, current));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    if (zoomed) zoomTo(fit);
    else
      zoomTo(closer, {
        x: e.clientX - window.innerWidth / 2,
        y: e.clientY - window.innerHeight / 2,
      });
  };

  const label = image.alt ? `Picture: ${image.alt}` : 'Picture from the report';
  const btn =
    'grid h-ctl w-ctl cursor-pointer place-items-center rounded-ctl border-0 transition hover:brightness-150';
  const btnStyle = { background: 'rgb(24 27 33 / 0.88)', color: '#fff' };

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      data-image-viewer
      className="fixed inset-0 z-[70] select-none outline-none"
      style={{ background: 'rgb(6 8 11 / 0.92)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      {natural === null && (
        // Read the natural size first, without showing anything
        <img
          key={index}
          ref={(el) => {
            if (el && el.complete && el.naturalWidth > 0) {
              const w = el.naturalWidth;
              const h = el.naturalHeight;
              queueMicrotask(() => setNatural({ w, h }));
            }
          }}
          src={image.src}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute opacity-0"
          onLoad={(e) => {
            const el = e.currentTarget;
            setNatural({ w: el.naturalWidth || 800, h: el.naturalHeight || 600 });
          }}
          onError={() => setNatural({ w: 800, h: 600 })}
        />
      )}
      {natural && (
        <img
          src={image.src}
          alt={image.alt}
          draggable={false}
          data-viewer-image={index}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          className="absolute left-1/2 top-1/2 max-w-none rounded-ctl"
          style={{
            width: natural.w * current,
            height: natural.h * current,
            transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px)`,
            cursor: zoomed ? 'grab' : 'zoom-in',
            background: isVector ? 'var(--card)' : undefined,
            boxShadow: '0 8px 40px rgb(0 0 0 / 0.5)',
          }}
        />
      )}

      <div className="absolute right-3 top-3 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => zoomTo(zoomed ? fit : closer)}
          title={zoomed ? 'Fit to window (0)' : `${zoomInLabel} (+)`}
          aria-label={zoomed ? 'Fit to window' : zoomInLabel}
          data-viewer-zoom
          className={btn}
          style={btnStyle}
        >
          {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={close}
          title="Close (Esc)"
          aria-label="Close"
          className={btn}
          style={btnStyle}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {many && (
        <>
          <button
            type="button"
            onClick={() => step(-1)}
            title="Previous picture (←)"
            aria-label="Previous picture"
            className={`${btn} absolute left-3 top-1/2 -translate-y-1/2`}
            style={btnStyle}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => step(1)}
            title="Next picture (→)"
            aria-label="Next picture"
            className={`${btn} absolute right-3 top-1/2 -translate-y-1/2`}
            style={btnStyle}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <div
            data-viewer-count
            title={`Picture ${index + 1} of ${images.length}`}
            aria-label={`Picture ${index + 1} of ${images.length}`}
            className="tabular absolute bottom-3 left-1/2 -translate-x-1/2 rounded-ctl px-2 py-0.5 text-small font-semibold"
            style={btnStyle}
          >
            {index + 1} / {images.length}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
