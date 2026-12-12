import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { referenceText, type FinderKind } from '../lib/finder';
import { useWorkspace } from '../state/workspace';

/** Puts text on the clipboard; false when the browser refuses. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A short tick after a copy, the same sign as the source location's copy button. */
export function useCopiedTick(): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const flash = () => {
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1400);
  };
  return [copied, flash];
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
  const [copied, flash] = useCopiedTick();
  const copy = async () => {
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
    if (text && (await copyToClipboard(text))) flash();
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={copied ? 'Copied' : 'Copy reference: where it is, its state and words, and a link'}
      aria-label="Copy reference"
      data-copy-reference={kind}
      data-copied={copied || undefined}
      className={className}
    >
      <CopiedIcon copied={copied} />
    </button>
  );
}
