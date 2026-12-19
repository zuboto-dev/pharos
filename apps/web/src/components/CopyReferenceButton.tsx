import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { referenceText, type FinderKind } from '../lib/finder';
import { useWorkspace } from '../state/workspace';

/**
 * Copy-reference icon contract across Pharos:
 * - Crosshair (`data-copy-icon="pick"`): Pick-on-screen mode (⌘⇧X) in sidebar/rail & Guides.
 * - Copy (`data-copy-icon="copy"`): 1-click structured reference (place, state, words, ID, link)
 *   in Task/Decision/File drawers, MapFrame, FindBox rows, and ReportReaderPage header.
 */

/** Puts text on the clipboard; falls back to a hidden textarea when the Clipboard API is missing. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback below.
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.position = 'fixed';
  box.style.opacity = '0';
  document.body.appendChild(box);
  try {
    box.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    box.remove();
    previousFocus?.focus?.();
  }
}

/** A short tick after a copy, the same sign as the source location's copy button. */
export function useCopiedTick(): [boolean, () => void, () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reset = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setCopied(false);
  }, []);
  useEffect(() => reset, [reset]);
  const flash = useCallback(() => {
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setCopied(false);
    }, 1400);
  }, []);
  return [copied, flash, reset];
}

export function CopiedIcon({ copied }: { copied: boolean }) {
  return copied ? (
    <Check className="h-3.5 w-3.5" aria-hidden="true" style={{ color: 'var(--ok)' }} />
  ) : (
    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
  );
}

/**
 * One icon button in a side panel's header: copies the thing's reference (its place, state,
 * words, id and link) to paste to an agent in its own app.
 */
export function CopyReferenceButton({
  kind,
  id,
  className = 'ph-icon-btn',
}: {
  kind: Exclude<FinderKind, 'section'>;
  id: string;
  className?: string;
}) {
  const { data } = useWorkspace();
  const [copied, flash, reset] = useCopiedTick();
  const copySeqRef = useRef(0);
  useEffect(() => {
    copySeqRef.current += 1;
    reset();
    return () => {
      copySeqRef.current += 1;
    };
  }, [kind, id, reset]);
  const copy = async () => {
    const seq = ++copySeqRef.current;
    const owner =
      kind === 'task'
        ? data.items.find((x) => x.id === id)
        : kind === 'decision'
          ? data.decisions.find((x) => x.id === id)
          : kind === 'report'
            ? data.documents.find((x) => x.id === id)
            : data.files.find((x) => x.id === id);
    if (!owner) return;
    const text = referenceText(data, { kind, id, projectId: owner.projectId }, window.location.origin);
    if (text && (await copyToClipboard(text)) && copySeqRef.current === seq) flash();
  };
  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        title={copied ? 'Copied' : 'Copy reference: where it is, its state and words, and a link'}
        aria-label="Copy reference"
        data-copy-reference={kind}
        data-copy-icon="copy"
        data-copied={copied || undefined}
        className={className}
      >
        <CopiedIcon copied={copied} />
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? 'Reference copied' : ''}
      </span>
    </>
  );
}
