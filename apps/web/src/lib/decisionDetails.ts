import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

export interface ContextLine {
  text: string;
  bullet: boolean;
}

const BULLET = /^\s*(?:[-*•–]|\d+[.)])\s+/;

/** Sentences of one plain line (keeps "$6.4k" and "Dec 18." in one piece). */
function sentences(line: string): string[] {
  const out: string[] = [];
  const re = /(.+?[.!?])(?=\s+["'(A-Z0-9])/g;
  let rest = line;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(line))) {
    out.push(m[1]!.trim());
    last = re.lastIndex;
  }
  rest = line.slice(last).trim();
  if (rest) out.push(rest);
  return out;
}

/**
 * The decision's background as short lines: split on line breaks and "- " bullets,
 * and a long plain line into its sentences, so it never shows as one paragraph block.
 */
export function contextLines(text: string): ContextLine[] {
  const out: ContextLine[] = [];
  // Inline bullets ("… - one - two") count as their own lines too
  const raw = text
    .replace(/\r\n?/g, '\n')
    .replace(/\s+-\s+(?=\S)/g, (m, offset: number, all: string) => {
      // Only when the dash starts a bullet list, not a range like "3 - 4 days"
      const before = all.slice(0, offset);
      return /[.:;!?]$/.test(before.trimEnd()) ? '\n- ' : m;
    });
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (BULLET.test(trimmed)) {
      out.push({ text: trimmed.replace(BULLET, '').trim(), bullet: true });
    } else {
      for (const s of sentences(trimmed.replace(/\s+/g, ' '))) out.push({ text: s, bullet: false });
    }
  }
  return out;
}

const MAX_SECTIONS = 50;

/**
 * Section titles of a report, read the same way the report page reads them: elements
 * with data-section (outside nav), or the h2 headings when there are none.
 */
export function reportSectionTitles(html: string): string[] {
  if (typeof DOMParser === 'undefined') return [];
  let parsed: Document;
  try {
    parsed = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return [];
  }
  const collect = (nodes: NodeListOf<Element>, fromAttr: boolean) => {
    const list: string[] = [];
    for (const el of nodes) {
      if (el.closest('nav')) continue;
      const raw = fromAttr ? el.getAttribute('data-section') : el.textContent;
      const title = String(raw ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (!title) continue;
      list.push(title);
      if (list.length >= MAX_SECTIONS) break;
    }
    return list;
  };
  const sections = collect(parsed.querySelectorAll('[data-section]'), true);
  return sections.length > 0 ? sections : collect(parsed.querySelectorAll('h2'), false);
}

/** The report's first plain picture (a data: image), for the full-size picture window. */
export function reportFirstImageSrc(html: string): { src: string; alt: string } | null {
  if (typeof DOMParser === 'undefined') return null;
  try {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const img = [...parsed.body.querySelectorAll('img')].find((el) =>
      (el.getAttribute('src') ?? '').startsWith('data:image/'),
    );
    if (!img) return null;
    // Only when the picture is the report's first one (the one the card shows); a diagram
    // written as data (<figure data-pharos-diagram>) counts as a chart before it is drawn
    const firstSvg = [...parsed.body.querySelectorAll('svg, figure[data-pharos-diagram]')].find(
      (el) => !el.classList.contains('ic') && el.getAttribute('aria-hidden') !== 'true',
    );
    if (firstSvg && firstSvg.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING) {
      return null;
    }
    return { src: img.getAttribute('src')!, alt: img.getAttribute('alt') ?? '' };
  } catch {
    return null;
  }
}

/** The open decision panel lives in the address (?decision=<id>), so a link opens it. */
export function useDecisionParam(): {
  openId: string | null;
  open: (id: string) => void;
  close: () => void;
  /** Link target (search only) that opens the panel on this page, keeping other parameters. */
  hrefFor: (id: string) => string;
} {
  const [params, setParams] = useSearchParams();
  const openId = params.get('decision');
  const hrefFor = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('decision', id);
    return `?${next.toString()}`;
  };
  const open = useCallback(
    (id: string) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('decision', id);
        return next;
      }),
    [setParams],
  );
  const close = useCallback(
    () =>
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('decision');
        return next;
      }),
    [setParams],
  );
  return { openId, open, close, hrefFor };
}
