import {
  AlertTriangle,
  Download,
  Maximize,
  RotateCw,
  WrapText,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { AttachedFile } from '@pharos/schema';
import {
  classifySourceFile,
  countLines,
  fileExtension,
  formatBytes,
  isTextKind,
  looksBinary,
  MAX_TABLE_ROWS,
  MAX_TEXT_PREVIEW_BYTES,
  parseDelimited,
  parseMarkdown,
  prettyJson,
  readTextCapped,
  sourceKindLabel,
  type MdBlock,
  type MdInline,
  type SourceViewKind,
} from '../lib/sourceFileViewer';
import { FileTypeIcon } from './FileTypeIcon';
import { ThinBar } from './WorkingSign';

/* ------------------------------------------------------------------------------------------------
 * Text loading
 * ---------------------------------------------------------------------------------------------- */

type TextState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'too-large'; bytes: number }
  | { status: 'binary' }
  | { status: 'ready'; text: string; truncated: boolean };

/** Fetches a text file once per address (and per retry), at most MAX_TEXT_PREVIEW_BYTES of it. */
function useCappedText(url: string, enabled: boolean, attempt: number): TextState {
  const [state, setState] = useState<TextState>({ status: enabled ? 'loading' : 'idle' });
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setState({ status: 'loading' });
    void (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setState({ status: 'error', message: `The server answered ${res.status}` });
          return;
        }
        const length = Number(res.headers?.get?.('content-length') ?? Number.NaN);
        if (Number.isFinite(length) && length > MAX_TEXT_PREVIEW_BYTES) {
          // Too big to show: leave the body unread and drop the connection
          setState({ status: 'too-large', bytes: length });
          controller.abort();
          return;
        }
        const { text, truncated } = await readTextCapped(res, MAX_TEXT_PREVIEW_BYTES);
        if (controller.signal.aborted) return;
        if (looksBinary(text)) setState({ status: 'binary' });
        else setState({ status: 'ready', text, truncated });
      } catch {
        if (controller.signal.aborted) return;
        setState({ status: 'error', message: 'The file could not be reached' });
      }
    })();
    return () => controller.abort();
  }, [url, enabled, attempt]);
  return state;
}

/* ------------------------------------------------------------------------------------------------
 * Small parts
 * ---------------------------------------------------------------------------------------------- */

function DownloadLink({
  file,
  contentUrl,
  primary = false,
}: {
  file: AttachedFile;
  contentUrl: string;
  primary?: boolean;
}) {
  return (
    <a
      href={contentUrl}
      download={file.name}
      title={`Download ${file.name}`}
      data-source-download
      className={
        primary
          ? 'inline-flex h-ctl items-center gap-1.5 rounded-ctl px-3 text-body font-semibold no-underline transition hover:opacity-90'
          : 'inline-flex h-ctl-sm items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold no-underline transition hover:bg-[var(--surface-2)]'
      }
      style={
        primary
          ? { background: 'var(--ink)', color: 'var(--bg)' }
          : { borderColor: 'var(--line-strong)', color: 'var(--ink)' }
      }
    >
      <Download className="h-3.5 w-3.5" aria-hidden="true" />
      Download
    </a>
  );
}

function IconButton({
  label,
  onClick,
  pressed,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      className="ph-icon-btn"
      style={pressed ? { color: 'var(--ink)', borderColor: 'var(--line-strong)' } : undefined}
    >
      {children}
    </button>
  );
}

/** Two-way switch: Formatted / Raw, or Table / Raw. */
function ViewSwitch({
  formattedLabel,
  raw,
  onChange,
}: {
  formattedLabel: string;
  raw: boolean;
  onChange: (raw: boolean) => void;
}) {
  const option = (label: string, value: boolean) => (
    <button
      type="button"
      aria-pressed={raw === value}
      onClick={() => onChange(value)}
      className="h-ctl-sm cursor-pointer px-2.5 text-small font-semibold transition"
      style={
        raw === value
          ? { background: 'var(--ink)', color: 'var(--bg)' }
          : { background: 'transparent', color: 'var(--mute)' }
      }
    >
      {label}
    </button>
  );
  return (
    <span
      role="group"
      aria-label="View"
      className="inline-flex overflow-hidden rounded-ctl border"
      style={{ borderColor: 'var(--line-strong)' }}
    >
      {option(formattedLabel, false)}
      {option('Raw', true)}
    </span>
  );
}

/** A calm centred card: unsupported files, binary data, too-large files, errors. */
function NoticeCard({
  file,
  contentUrl,
  kindText,
  title,
  body,
  action,
  tone = 'calm',
}: {
  file: AttachedFile;
  contentUrl: string;
  kindText: string;
  title: string;
  body?: string;
  action?: ReactNode;
  tone?: 'calm' | 'error';
}) {
  return (
    <div className="flex h-full w-full items-center justify-center p-8" data-source-notice>
      <div
        className="w-full max-w-md border-t border-b py-6"
        style={{ borderColor: tone === 'error' ? 'var(--danger)' : 'var(--ink)' }}
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex shrink-0" style={{ color: 'var(--ink)' }}>
            {tone === 'error' ? (
              <AlertTriangle className="h-5 w-5" aria-hidden="true" style={{ color: 'var(--danger)' }} />
            ) : (
              <FileTypeIcon type={file.fileType} className="h-5 w-5" />
            )}
          </span>
          <div className="min-w-0">
            <div className="break-words text-lead font-bold">{file.name}</div>
            <div
              className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-small tabular"
              style={{ color: 'var(--mute)' }}
            >
              <span title="Type">{kindText}</span>
              <span title="Size">{file.sizeLabel}</span>
            </div>
          </div>
        </div>
        <p className="mt-5 text-body font-semibold" style={{ color: 'var(--ink)' }}>
          {title}
        </p>
        {body && (
          <p className="mt-1 text-body" style={{ color: 'var(--mute)' }}>
            {body}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {action}
          <DownloadLink file={file} contentUrl={contentUrl} primary />
        </div>
      </div>
    </div>
  );
}

function SourceText({ text, wrap }: { text: string; wrap: boolean }) {
  return (
    <pre
      data-source-text
      className={`m-0 min-h-full px-6 py-5 font-mono text-body leading-relaxed ${
        wrap ? 'whitespace-pre-wrap break-words' : 'w-max min-w-full whitespace-pre'
      }`}
      style={{ color: 'var(--ink)' }}
    >
      {text}
    </pre>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Markdown, rendered as React elements (never as an HTML string)
 * ---------------------------------------------------------------------------------------------- */

function MdInlines({ nodes }: { nodes: MdInline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case 'text':
            return <Fragment key={i}>{n.v}</Fragment>;
          case 'code':
            return (
              <code
                key={i}
                className="rounded-ctl px-1 font-mono"
                style={{ background: 'var(--surface-2)' }}
              >
                {n.v}
              </code>
            );
          case 'strong':
            return (
              <strong key={i} className="font-bold">
                <MdInlines nodes={n.c} />
              </strong>
            );
          case 'em':
            return (
              <em key={i}>
                <MdInlines nodes={n.c} />
              </em>
            );
          case 'link':
            return n.href ? (
              <a
                key={i}
                href={n.href}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="underline underline-offset-2"
                style={{ color: 'var(--accent)' }}
              >
                <MdInlines nodes={n.c} />
              </a>
            ) : (
              <span key={i} data-md-unsafe-link>
                <MdInlines nodes={n.c} />
              </span>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

const HEADING_CLASS: Record<number, string> = {
  1: 'mt-8 mb-3 text-title font-bold leading-tight first:mt-0',
  2: 'mt-7 mb-2 border-b pb-1 text-lead font-bold first:mt-0',
  3: 'mt-6 mb-2 text-lead font-semibold first:mt-0',
  4: 'mt-5 mb-1.5 text-body font-semibold first:mt-0',
  5: 'mt-5 mb-1.5 text-body font-semibold first:mt-0',
  6: 'mt-5 mb-1.5 text-body font-semibold first:mt-0',
};

function MdBlocks({ blocks }: { blocks: MdBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'heading': {
            const Tag = `h${b.level}` as 'h1';
            return (
              <Tag
                key={i}
                className={HEADING_CLASS[b.level]}
                style={b.level === 2 ? { borderColor: 'var(--line)' } : undefined}
              >
                <MdInlines nodes={b.c} />
              </Tag>
            );
          }
          case 'para':
            return (
              <p key={i} className="my-3 whitespace-pre-line">
                <MdInlines nodes={b.c} />
              </p>
            );
          case 'code':
            return (
              <pre
                key={i}
                className="my-4 overflow-x-auto px-4 py-3 font-mono text-body"
                style={{ background: 'var(--surface-2)' }}
                data-md-code={b.lang || undefined}
              >
                <code>{b.v}</code>
              </pre>
            );
          case 'quote':
            return (
              <blockquote
                key={i}
                className="my-4 border-l-2 pl-4"
                style={{ borderColor: 'var(--line-strong)', color: 'var(--mute)' }}
              >
                <MdBlocks blocks={b.c} />
              </blockquote>
            );
          case 'list': {
            const items = b.items.map((item, j) => (
              <li key={j} className="my-1 pl-1 [&>p]:my-0">
                <MdBlocks blocks={item} />
              </li>
            ));
            return b.ordered ? (
              <ol key={i} start={b.start} className="my-3 list-decimal pl-6">
                {items}
              </ol>
            ) : (
              <ul key={i} className="my-3 list-disc pl-6">
                {items}
              </ul>
            );
          }
          case 'hr':
            return <hr key={i} className="my-6 border-0 border-t" style={{ borderColor: 'var(--line)' }} />;
          default:
            return null;
        }
      })}
    </>
  );
}

/* ------------------------------------------------------------------------------------------------
 * CSV / TSV table
 * ---------------------------------------------------------------------------------------------- */

function DelimitedTable({ rows }: { rows: string[][] }) {
  const [header = [], ...body] = rows;
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const shown = body.slice(0, MAX_TABLE_ROWS);
  const cols = Array.from({ length: width }, (_, i) => i);
  return (
    <div className="flex min-h-full flex-col">
      <table className="w-max min-w-full border-separate border-spacing-0 text-body tabular" data-source-table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th
                key={c}
                scope="col"
                className="sticky top-0 z-10 border-b px-3 py-2 text-left font-semibold whitespace-nowrap"
                style={{ background: 'var(--card)', borderColor: 'var(--ink)' }}
              >
                {header[c] ?? ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, r) => (
            <tr key={r}>
              {cols.map((c) => (
                <td
                  key={c}
                  className="border-b px-3 py-1.5 align-top whitespace-pre-wrap"
                  style={{ borderColor: 'var(--line)' }}
                >
                  {row[c] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > MAX_TABLE_ROWS && (
        <p className="px-3 py-3 text-small tabular" style={{ color: 'var(--mute)' }} data-table-cap>
          Showing first {MAX_TABLE_ROWS.toLocaleString()} of {body.length.toLocaleString()} rows
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The modal
 * ---------------------------------------------------------------------------------------------- */

const ZOOM_STEP = 1.25;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 8;

/**
 * A stored source file shown inside Pharos over the page: pictures with fit / full size and zoom,
 * PDFs in a frame, text, Markdown, JSON and CSV read and laid out, anything else as a card with
 * its download. Escape, the close icon or a click outside shuts it and only it.
 */
export function SourceFileModal({
  file,
  contentUrl,
  onClose,
}: {
  file: AttachedFile;
  contentUrl: string;
  onClose: () => void;
}) {
  const kind: SourceViewKind = useMemo(() => classifySourceFile(file), [file]);
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pressedOnBackdrop = useRef(false);

  // Image view: null = fitted to the window; a number = that scale of the natural size
  const [zoom, setZoom] = useState<number | null>(null);
  const [imgStatus, setImgStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [mediaError, setMediaError] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  // Text views
  const [raw, setRaw] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const text = useCappedText(contentUrl, isTextKind(kind), attempt);

  // A new address starts the views over (the first render already starts clean)
  const shownUrl = useRef(contentUrl);
  useEffect(() => {
    if (shownUrl.current === contentUrl) return;
    shownUrl.current = contentUrl;
    setZoom(null);
    setImgStatus('loading');
    setMediaError(false);
    setNatural(null);
    setRaw(false);
    setAttempt(0);
  }, [contentUrl]);

  // A picture already in the browser's cache (the preview's thumbnail) may be complete before
  // React attaches onLoad: read its size on mount so the loading bar does not stay on
  const imgRef = useCallback((el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth > 0) {
      setNatural({ w: el.naturalWidth, h: el.naturalHeight });
      setImgStatus('ready');
    }
  }, []);

  // Parsing a 512 KB file is slow: done once per text, not on every switch or wrap change
  const readyText = text.status === 'ready' ? text.text : null;
  const parsed = useMemo(() => {
    if (readyText === null) return null;
    return {
      lines: countLines(readyText),
      markdown: kind === 'markdown' ? parseMarkdown(readyText) : null,
      json: kind === 'json' ? prettyJson(readyText) : null,
      rows: kind === 'csv' || kind === 'tsv' ? parseDelimited(readyText, kind === 'tsv' ? '\t' : ',') : null,
    };
  }, [kind, readyText]);

  // The page under the window does not scroll
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Focus moves in on open and goes back to what opened it on close
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  // Escape closes this window only: caught before the panels, drawers and maps under it see it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  const zoomIn = useCallback(() => setZoom((z) => Math.min(ZOOM_MAX, z === null ? 1 : z * ZOOM_STEP)), []);
  const zoomOut = useCallback(
    () => setZoom((z) => (z === null ? 0.5 : Math.max(ZOOM_MIN, z / ZOOM_STEP))),
    [],
  );
  const toggleFit = useCallback(() => setZoom((z) => (z === null ? 1 : null)), []);

  // A zoom button that just reached its limit is disabled and drops the focus to the page:
  // bring it back to the window so the keys and the Tab loop keep working
  useEffect(() => {
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
  }, [zoom]);

  const onPanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      // Keep the focus inside the window
      const items = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (kind !== 'image' || imgStatus === 'error' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomIn();
    else if (e.key === '-' || e.key === '_') zoomOut();
    else if (e.key === '0') setZoom(null);
    else if (e.key === '1') setZoom(1);
    else return;
    e.preventDefault();
  };

  // Events inside the window do not travel up the React tree to the panel that opened it
  const stop = (e: SyntheticEvent) => e.stopPropagation();

  const mime = file.mimeType?.split(';')[0]?.trim();
  const ext = fileExtension(file.name);
  const kindText = mime || (ext ? `.${ext}` : sourceKindLabel(kind));
  const lineCount = parsed ? parsed.lines : null;
  const zoomLabel = zoom === null ? 'Fit' : `${Math.round(zoom * 100)}%`;

  const formattedLabel = kind === 'csv' || kind === 'tsv' ? 'Table' : 'Formatted';
  const hasSwitch =
    text.status === 'ready' && (kind === 'markdown' || kind === 'json' || kind === 'csv' || kind === 'tsv');
  const showsSource =
    text.status === 'ready' && (raw || kind === 'html' || kind === 'code' || kind === 'text');

  let body: ReactNode;
  if (kind === 'image') {
    body =
      imgStatus === 'error' ? (
        <NoticeCard
          file={file}
          contentUrl={contentUrl}
          kindText={kindText}
          title="This picture could not be shown"
          body="Download it to open it in another program."
          tone="error"
        />
      ) : (
        <div
          className="ph-scroll flex h-full w-full overflow-auto p-6"
          style={{ background: 'var(--surface-2)' }}
          data-image-stage
        >
          <img
            key={contentUrl}
            ref={imgRef}
            src={contentUrl}
            alt={file.summary || file.name}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth) setNatural({ w: img.naturalWidth, h: img.naturalHeight });
              setImgStatus('ready');
            }}
            onError={() => setImgStatus('error')}
            onClick={toggleFit}
            data-zoom={zoom === null ? 'fit' : String(zoom)}
            title={zoom === null ? 'Show at full size' : 'Fit to the window'}
            className={`m-auto block select-none ${
              zoom === null ? 'max-h-full max-w-full cursor-zoom-in object-contain' : 'max-w-none cursor-zoom-out'
            }`}
            style={
              zoom === null
                ? undefined
                : natural
                  ? { width: natural.w * zoom, height: natural.h * zoom }
                  : { transform: `scale(${zoom})` }
            }
          />
        </div>
      );
  } else if (kind === 'video') {
    body = mediaError ? (
      <NoticeCard
        file={file}
        contentUrl={contentUrl}
        kindText={kindText}
        title="This video could not be played in this browser"
        body="Download it to open it in a local media player."
        tone="error"
      />
    ) : (
      <div
        className="flex h-full w-full items-center justify-center p-6"
        style={{ background: 'var(--surface-2)' }}
        data-video-stage
      >
        <video
          key={contentUrl}
          src={contentUrl}
          controls
          playsInline
          preload="metadata"
          onError={() => setMediaError(true)}
          className="max-h-full max-w-full"
          style={{ background: 'var(--ink)' }}
          data-source-video
        />
      </div>
    );
  } else if (kind === 'audio') {
    body = mediaError ? (
      <NoticeCard
        file={file}
        contentUrl={contentUrl}
        kindText={kindText}
        title="This audio file could not be played in this browser"
        body="Download it to open it in a local media player."
        tone="error"
      />
    ) : (
      <div
        className="flex h-full w-full items-center justify-center p-8"
        style={{ background: 'var(--surface-2)' }}
        data-audio-stage
      >
        <div
          className="w-full max-w-xl border p-6"
          style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
        >
          <div className="mb-3 text-body font-semibold">{file.name}</div>
          <audio
            key={contentUrl}
            src={contentUrl}
            controls
            preload="metadata"
            onError={() => setMediaError(true)}
            className="block w-full"
            data-source-audio
          />
        </div>
      </div>
    );
  } else if (kind === 'pdf') {
    body = (
      <div className="flex h-full w-full flex-col">
        <iframe
          src={contentUrl}
          title={file.name}
          className="h-full min-h-[70vh] w-full flex-1 border-0"
          style={{ background: 'var(--surface-2)' }}
          data-source-pdf
        />
        <div
          className="flex items-center justify-between gap-3 border-t px-5 py-2 text-small"
          style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
        >
          <span>If the PDF does not show here, download it to open it in another program.</span>
        </div>
      </div>
    );
  } else if (kind === 'unsupported') {
    body = (
      <NoticeCard
        file={file}
        contentUrl={contentUrl}
        kindText={kindText}
        title="Inline preview isn't available for this file type"
        body="Download it to open it in the program that made it."
      />
    );
  } else if (text.status === 'loading' || text.status === 'idle') {
    // Wordless: the thin bar shows it; the words are for screen readers
    body = (
      <div className="flex h-full w-full items-center justify-center" aria-busy="true">
        <span role="status" className="sr-only" data-source-loading>
          Loading file…
        </span>
      </div>
    );
  } else if (text.status === 'error') {
    body = (
      <NoticeCard
        file={file}
        contentUrl={contentUrl}
        kindText={kindText}
        title="This file could not be loaded"
        body={text.message}
        tone="error"
        action={
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold transition hover:bg-[var(--surface-2)]"
            style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        }
      />
    );
  } else if (text.status === 'too-large') {
    body = (
      <NoticeCard
        file={file}
        contentUrl={contentUrl}
        kindText={kindText}
        title={`File is too large for inline text preview (${formatBytes(text.bytes)})`}
        body={`Pharos shows text files up to ${formatBytes(MAX_TEXT_PREVIEW_BYTES)} here.`}
      />
    );
  } else if (text.status === 'binary') {
    body = (
      <NoticeCard
        file={file}
        contentUrl={contentUrl}
        kindText={kindText}
        title="Inline preview isn't available for this file type"
        body="It holds binary data, not text."
      />
    );
  } else {
    let view: ReactNode;
    if (showsSource) {
      view = <SourceText text={text.text} wrap={wrap} />;
    } else if (kind === 'markdown') {
      view = (
        <article
          className="mx-auto max-w-3xl px-6 py-6 text-body leading-relaxed"
          style={{ color: 'var(--ink)' }}
          data-source-markdown
        >
          <MdBlocks blocks={parsed?.markdown ?? []} />
        </article>
      );
    } else if (kind === 'json') {
      const pretty = parsed?.json ?? null;
      view = pretty === null ? (
        <>
          <p
            className="border-b px-6 py-2 text-small"
            style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
            data-json-invalid
          >
            This is not valid JSON{text.truncated ? ' (the file is cut short here)' : ''}, so it is
            shown as written.
          </p>
          <SourceText text={text.text} wrap={wrap} />
        </>
      ) : (
        <SourceText text={pretty} wrap={wrap} />
      );
    } else {
      view = <DelimitedTable rows={parsed?.rows ?? []} />;
    }
    body = (
      <div className="flex h-full w-full flex-col">
        {text.truncated && (
          <p
            className="border-b px-6 py-2 text-small"
            style={{ borderColor: 'var(--line)', color: 'var(--mute)', background: 'var(--surface-2)' }}
            data-source-truncated
          >
            Showing first {formatBytes(MAX_TEXT_PREVIEW_BYTES)} — download to inspect the full file
          </p>
        )}
        <div className="ph-scroll min-h-0 flex-1 overflow-auto">{view}</div>
      </div>
    );
  }

  const loading =
    (kind === 'image' && imgStatus === 'loading') || (isTextKind(kind) && text.status === 'loading');

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4"
      data-source-file-backdrop
      onMouseDown={(e) => {
        pressedOnBackdrop.current = e.target === e.currentTarget;
        stop(e);
      }}
      onClick={(e) => {
        // A press that began inside (selecting text) and ended outside does not close
        if (e.target === e.currentTarget && pressedOnBackdrop.current) onClose();
        pressedOnBackdrop.current = false;
        stop(e);
      }}
      onPointerDown={stop}
      onKeyDown={stop}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-source-file-modal={file.id}
        data-source-kind={kind}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
        className="relative flex h-[88vh] w-[92vw] max-w-6xl flex-col overflow-hidden border outline-none ph-pop"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
      >
        <ThinBar label="Loading file" active={loading} />
        <header
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-5 py-3"
          style={{ borderColor: 'var(--line)' }}
        >
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-1 inline-flex shrink-0" style={{ color: 'var(--ink)' }}>
              <FileTypeIcon type={file.fileType} className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-lead font-bold leading-snug" title={file.name}>
                {file.name}
              </h2>
              <div
                className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-small tabular"
                style={{ color: 'var(--mute)' }}
              >
                <span title="Type">{sourceKindLabel(kind)}</span>
                {mime && <span title="MIME type">{mime}</span>}
                <span title="Size">{file.sizeLabel}</span>
                {lineCount !== null && (
                  <span title="Lines" data-line-count>
                    {lineCount.toLocaleString()} {lineCount === 1 ? 'line' : 'lines'}
                  </span>
                )}
                {(file.topic ?? file.folder) && <span title="Topic">{file.topic ?? file.folder}</span>}
              </div>
            </div>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {kind === 'image' && imgStatus !== 'error' && (
              <span className="flex items-center gap-0.5" role="group" aria-label="Zoom">
                <IconButton
                  label="Zoom out (−)"
                  onClick={zoomOut}
                  disabled={zoom !== null && zoom <= ZOOM_MIN}
                >
                  <ZoomOut className="h-4 w-4" aria-hidden="true" />
                </IconButton>
                <button
                  type="button"
                  onClick={toggleFit}
                  aria-label={zoom === null ? 'Show at full size (1)' : 'Fit to window (0)'}
                  title={zoom === null ? 'Show at full size (1)' : 'Fit to window (0)'}
                  className="ph-icon-btn tabular text-small font-semibold"
                  data-zoom-label
                >
                  {zoom === null ? (
                    <span className="inline-flex items-center gap-1">
                      <Maximize className="h-3.5 w-3.5" aria-hidden="true" />
                      Fit
                    </span>
                  ) : (
                    zoomLabel
                  )}
                </button>
                <IconButton
                  label="Zoom in (+)"
                  onClick={zoomIn}
                  disabled={zoom !== null && zoom >= ZOOM_MAX}
                >
                  <ZoomIn className="h-4 w-4" aria-hidden="true" />
                </IconButton>
              </span>
            )}
            {hasSwitch && <ViewSwitch formattedLabel={formattedLabel} raw={raw} onChange={setRaw} />}
            {showsSource && (
              <IconButton
                label={wrap ? 'Stop wrapping lines' : 'Wrap long lines'}
                onClick={() => setWrap((w) => !w)}
                pressed={wrap}
              >
                <WrapText className="h-4 w-4" aria-hidden="true" />
              </IconButton>
            )}
            <DownloadLink file={file} contentUrl={contentUrl} />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              title="Close (Esc)"
              className="ph-icon-btn"
              data-source-close
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="relative min-h-0 flex-1">{body}</div>
      </div>
    </div>,
    document.body,
  );
}
