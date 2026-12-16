import { z } from 'zod';
import {
  cleanSectionTitle,
  decodeHtmlEntities,
  detachString,
  extractBoardBlockFromHtml,
  findRawTextClose,
  hashReportHtml,
  isTagNameChar,
  MAX_REPORT_SECTIONS,
  parseOpenTag,
} from './report-meta.js';

export const ReportSectionChangeKindSchema = z.enum(['added', 'modified']);
export type ReportSectionChangeKind = z.infer<typeof ReportSectionChangeKindSchema>;

export const ReportSectionDiffSchema = z.object({
  /** 0-based index into current report's extracted section list (fallback when titleKey is unavailable). */
  sectionIndex: z.number().int().nonnegative(),
  /** Normalized title + duplicate occurrence key (e.g. "overview" or "findings#2") immune to CSS-hidden index shifts. */
  titleKey: z.string().min(1).optional(),
  title: z.string().min(1),
  kind: ReportSectionChangeKindSchema,
  /** Number of newly added or edited blocks (text blocks + figures + standalone SVGs) in this section. */
  changedBlockCount: z.number().int().nonnegative(),
  /** Number of blocks present in the previous revision that were removed or replaced in this section. */
  removedBlockCount: z.number().int().nonnegative().default(0),
  /** FNV-1a fingerprints of added/edited text blocks inside a modified section (matched in the iframe bridge). */
  changedBlockFingerprints: z.array(z.string().min(1)).default([]),
  /** 0-based ordinals of changed `<figure>` elements inside this section (covers diagrams, charts, images). */
  changedFigureIndices: z.array(z.number().int().nonnegative()).default([]),
  /** 0-based ordinals of changed standalone `<svg>` elements (outside `<figure>`) inside this section. */
  changedSvgIndices: z.array(z.number().int().nonnegative()).default([]),
  /** Short plain-text preview (<= 160 chars) of the first added/edited block for tooltips and summaries. */
  preview: z.string().optional(),
});
export type ReportSectionDiff = z.infer<typeof ReportSectionDiffSchema>;

export const ReportRevisionDiffSchema = z.object({
  fromRevision: z.number().int().positive(),
  toRevision: z.number().int().positive(),
  fromUpdatedAt: z.string().optional(),
  toUpdatedAt: z.string().optional(),
  hasChanges: z.boolean(),
  titleChanged: z.boolean(),
  previousTitle: z.string().optional(),
  currentTitle: z.string().optional(),
  takeawayChanged: z.boolean(),
  previousTakeaway: z.string().optional(),
  currentTakeaway: z.string().optional(),
  /** True when the embedded `pharos-board` JSON definition changed between revisions. */
  boardChanged: z.boolean().default(false),
  /** True when content outside named sections (intro/KPIs, inter-section, trailing, or unsectioned body) changed. */
  introChanged: z.boolean(),
  introChangedBlockCount: z.number().int().nonnegative().default(0),
  introRemovedBlockCount: z.number().int().nonnegative().default(0),
  introChangedBlockFingerprints: z.array(z.string().min(1)).default([]),
  introChangedFigureIndices: z.array(z.number().int().nonnegative()).default([]),
  introChangedSvgIndices: z.array(z.number().int().nonnegative()).default([]),
  introPreview: z.string().optional(),
  addedSections: z.number().int().nonnegative(),
  modifiedSections: z.number().int().nonnegative(),
  removedSections: z.array(z.string()).default([]),
  sections: z.array(ReportSectionDiffSchema).default([]),
});
export type ReportRevisionDiff = z.infer<typeof ReportRevisionDiffSchema>;

export const DocumentRevisionSummarySchema = z.object({
  revisionNumber: z.number().int().positive(),
  title: z.string().min(1),
  summary: z.string().min(1),
  takeaway: z.string().min(1),
  htmlHash: z.string().min(1),
  createdAt: z.string().min(1),
  isCurrent: z.boolean().optional(),
  /** Present on board reports so historical snapshots render their own revision-specific board diagram. */
  boardJson: z.string().optional(),
});
export type DocumentRevisionSummary = z.infer<typeof DocumentRevisionSummarySchema>;

export const DocumentRevisionsResponseSchema = z.object({
  documentId: z.string().min(1),
  currentRevision: z.number().int().positive(),
  lastViewedRevision: z.number().int().positive().nullable(),
  revisions: z.array(DocumentRevisionSummarySchema),
});
export type DocumentRevisionsResponse = z.infer<typeof DocumentRevisionsResponseSchema>;

export const DocumentDiffResponseSchema = z.object({
  documentId: z.string().min(1),
  currentRevision: z.number().int().positive(),
  lastViewedRevision: z.number().int().positive().nullable(),
  diff: ReportRevisionDiffSchema,
});
export type DocumentDiffResponse = z.infer<typeof DocumentDiffResponseSchema>;

// ── Internal DOM-free HTML section & block extractor ────────────────────────

const MAX_DIFF_FINGERPRINTS_PER_SECTION = 80;
const MAX_PREVIEW_CHARS = 160;

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const SPACING_TAGS = new Set([
  'br', 'td', 'th', 'div', 'p', 'li', 'dt', 'dd', 'tr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'summary',
]);

const LEAF_TEXT_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'dt', 'dd', 'summary']);

function isStaticHidden(attrs: Map<string, string>): boolean {
  if (attrs.has('hidden')) return true;
  if (attrs.get('aria-hidden')?.trim().toLowerCase() === 'true') return true;
  const style = attrs.get('style');
  if (style && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(style)) {
    return true;
  }
  return false;
}

function hasClassToken(attrs: Map<string, string>, token: string): boolean {
  const cls = attrs.get('class');
  if (!cls) return false;
  return cls.split(/\s+/).includes(token);
}

/**
 * Deterministic block text hash matching the bridge's `hashNormText()` verbatim.
 */
export function hashNormalizedBlockText(text: string): string {
  const norm = text.replace(/\s+/g, ' ').trim();
  return hashReportHtml(norm);
}

function normalizePlainText(raw: string): string {
  return decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function truncatePreview(text: string): string | undefined {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  const sliced = clean.length > MAX_PREVIEW_CHARS ? `${clean.slice(0, MAX_PREVIEW_CHARS - 1).trimEnd()}…` : clean;
  return detachString(sliced);
}

/**
 * Normalizes a `<figure>` or `<svg>` fragment for content comparison so cosmetic
 * whitespace or compilation markers (`data-pharos-*-compiled`) never create false diffs.
 */
function normalizeMarkupDigest(rawFragment: string): string {
  const stripped = rawFragment
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\bdata-pharos-(?:diagram|chart)-compiled\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return hashReportHtml(stripped);
}

/** Extracts visible body content (excluding `<head>` when a full HTML document is supplied). */
function extractBodySlice(html: string): string {
  const len = html.length;
  let i = 0;
  let bodyStart = -1;
  let bodyEnd = -1;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }
    if (lt + 1 < len && html.charCodeAt(lt + 1) === 47 /* '/' */) {
      let k = lt + 2;
      while (k < len && isTagNameChar(html.charCodeAt(k))) k++;
      const closeName = html.slice(lt + 2, k).toLowerCase();
      const gt = html.indexOf('>', k);
      i = gt === -1 ? len : gt + 1;
      if (closeName === 'body' && bodyStart !== -1) {
        bodyEnd = lt;
      }
      continue;
    }
    const open = parseOpenTag(html, lt);
    if (!open) {
      i = lt + 1;
      continue;
    }
    i = open.endIndex;
    if (open.tagName === 'script' || open.tagName === 'style') {
      if (!open.selfClosing) i = findRawTextClose(html, i, open.tagName).closeEnd;
      continue;
    }
    if (open.tagName === 'body' && bodyStart === -1 && !open.selfClosing) {
      bodyStart = open.endIndex;
    }
  }

  if (bodyStart !== -1) {
    return html.slice(bodyStart, bodyEnd === -1 ? len : bodyEnd);
  }
  return html;
}

interface SectionRange {
  title: string;
  start: number;
  end: number;
  isHeading: boolean;
  impulseSlot?: string;
}

interface ParsedSectionSlices {
  introHtml: string;
  sections: Array<{ index: number; title: string; html: string; impulseSlot?: string }>;
}

/**
 * Splits a report's body HTML into an optional intro slice (before section 0, or whole body
 * when unsectioned) plus ordered section slices matching `collectSectionNodes()` in the iframe.
 */
function splitReportIntoSections(html: string): ParsedSectionSlices {
  const body = extractBodySlice(html);
  const len = body.length;

  const dataSections: SectionRange[] = [];
  const openDataContainers: Array<{ tagName: string; depth: number; range: SectionRange }> = [];
  const h2Sections: SectionRange[] = [];

  let i = 0;
  let navDepth = 0;
  let headDepth = 0;
  let templateDepth = 0;
  let hiddenTag: string | null = null;
  let hiddenDepth = 0;

  let h2Depth = 0;
  let h2Start = -1;
  let h2Chunks: string[] = [];

  while (i < len) {
    const lt = body.indexOf('<', i);
    if (lt === -1) {
      if (h2Depth > 0 && navDepth === 0 && headDepth === 0 && templateDepth === 0 && hiddenDepth === 0) {
        h2Chunks.push(body.slice(i));
      }
      break;
    }

    if (lt > i && h2Depth > 0 && navDepth === 0 && headDepth === 0 && templateDepth === 0 && hiddenDepth === 0) {
      h2Chunks.push(body.slice(i, lt));
    }

    if (body.startsWith('<!--', lt)) {
      const endComment = body.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Closing tag
    if (lt + 1 < len && body.charCodeAt(lt + 1) === 47 /* '/' */) {
      let k = lt + 2;
      while (k < len && isTagNameChar(body.charCodeAt(k))) k++;
      const closeName = body.slice(lt + 2, k).toLowerCase();
      const gt = body.indexOf('>', k);
      const closeEnd = gt === -1 ? len : gt + 1;
      i = closeEnd;

      if (closeName === 'head' && headDepth > 0) {
        headDepth--;
        continue;
      }
      if (headDepth > 0) continue;

      if (closeName === 'template' && templateDepth > 0) {
        templateDepth--;
        continue;
      }
      if (templateDepth > 0) continue;

      if (closeName === 'nav' && navDepth > 0) {
        navDepth--;
        continue;
      }
      if (navDepth > 0) continue;
      if (hiddenDepth > 0 && closeName === hiddenTag) {
        hiddenDepth--;
        if (hiddenDepth === 0) hiddenTag = null;
      }
      if (closeName === 'h2' && h2Depth > 0) {
        h2Depth--;
        if (
          h2Depth === 0 &&
          navDepth === 0 &&
          hiddenDepth === 0 &&
          h2Start !== -1 &&
          h2Sections.length < MAX_REPORT_SECTIONS
        ) {
          const title = cleanSectionTitle(h2Chunks.join(''));
          if (title) {
            h2Sections.push({ title, start: h2Start, end: len, isHeading: true });
          }
        }
        if (h2Depth === 0) {
          h2Chunks = [];
          h2Start = -1;
        }
      }

      // Close matching open data-section container(s)
      for (let c = openDataContainers.length - 1; c >= 0; c--) {
        const entry = openDataContainers[c]!;
        if (entry.tagName === closeName) {
          entry.depth--;
          if (entry.depth <= 0) {
            entry.range.end = closeEnd;
            openDataContainers.splice(c, 1);
          }
          break;
        }
      }
      continue;
    }

    // Declaration / PI
    if (lt + 1 < len) {
      const nextCh = body.charCodeAt(lt + 1);
      if (nextCh === 33 /* '!' */ || nextCh === 63 /* '?' */) {
        const gt = body.indexOf('>', lt + 2);
        i = gt === -1 ? len : gt + 1;
        continue;
      }
    }

    const openTag = parseOpenTag(body, lt);
    if (!openTag) {
      if (h2Depth > 0 && navDepth === 0 && headDepth === 0 && templateDepth === 0 && hiddenDepth === 0) {
        h2Chunks.push('<');
      }
      i = lt + 1;
      continue;
    }

    i = openTag.endIndex;
    const isVoid = openTag.selfClosing || VOID_TAGS.has(openTag.tagName);

    if (openTag.tagName === 'script' || openTag.tagName === 'style') {
      if (!openTag.selfClosing) {
        i = findRawTextClose(body, i, openTag.tagName).closeEnd;
      }
      continue;
    }

    if (openTag.tagName === 'head') {
      if (!isVoid) headDepth++;
      continue;
    }
    if (headDepth > 0) continue;

    if (openTag.tagName === 'template') {
      if (!isVoid) templateDepth++;
      continue;
    }
    if (templateDepth > 0) continue;

    if (openTag.tagName === 'nav') {
      if (!isVoid) navDepth++;
      continue;
    }
    if (navDepth > 0) continue;

    let pushedDataContainer = false;
    if (hiddenDepth > 0) {
      if (!isVoid && openTag.tagName === hiddenTag) hiddenDepth++;
      // Still track nested same-tag depth inside any open data-section container
      if (!isVoid) {
        for (let c = openDataContainers.length - 1; c >= 0; c--) {
          if (openDataContainers[c]!.tagName === openTag.tagName) {
            openDataContainers[c]!.depth++;
            break;
          }
        }
      }
      continue;
    }

    const tagHidden = isStaticHidden(openTag.attrs);
    if (tagHidden) {
      if (!isVoid) {
        hiddenTag = openTag.tagName;
        hiddenDepth = 1;
        for (let c = openDataContainers.length - 1; c >= 0; c--) {
          if (openDataContainers[c]!.tagName === openTag.tagName) {
            openDataContainers[c]!.depth++;
            break;
          }
        }
      }
      continue;
    }

    if (openTag.attrs.has('data-section') && dataSections.length < MAX_REPORT_SECTIONS) {
      const title = cleanSectionTitle(openTag.attrs.get('data-section') ?? '');
      if (title) {
        const isHeading = HEADING_TAGS.has(openTag.tagName);
        const impulseSlot = openTag.attrs.get('data-pharos-impulse-slot')?.trim() || undefined;
        const range: SectionRange = {
          title,
          start: lt,
          end: len,
          isHeading,
          ...(impulseSlot ? { impulseSlot } : {}),
        };
        dataSections.push(range);
        if (!isHeading && !isVoid) {
          openDataContainers.push({ tagName: openTag.tagName, depth: 1, range });
          pushedDataContainer = true;
        }
      }
    }

    // Track depth of nested non-data-section same-tag elements inside open data-section containers
    if (!isVoid && !pushedDataContainer) {
      for (let c = openDataContainers.length - 1; c >= 0; c--) {
        if (openDataContainers[c]!.tagName === openTag.tagName) {
          openDataContainers[c]!.depth++;
          break;
        }
      }
    }

    if (openTag.tagName === 'h2' && !isVoid) {
      if (h2Depth === 0) {
        h2Chunks = [];
        h2Start = lt;
      }
      h2Depth++;
    }
  }

  const chosen = dataSections.length > 0 ? dataSections : h2Sections;
  // Finalize heading-anchored section ends to the start of the next section
  for (let idx = 0; idx < chosen.length; idx++) {
    const cur = chosen[idx]!;
    if (cur.isHeading) {
      cur.end = idx + 1 < chosen.length ? chosen[idx + 1]!.start : len;
    }
  }

  // Extract a slice excluding any nested inner intervals so outer sections do not bleed into child sections
  const sliceExcluding = (start: number, end: number, exclusions: Array<{ start: number; end: number }>): string => {
    const clampedEnd = Math.max(start, end);
    if (exclusions.length === 0) return body.slice(start, clampedEnd);
    const sorted = exclusions
      .filter((r) => r.end > start && r.start < clampedEnd)
      .sort((a, b) => a.start - b.start);
    if (sorted.length === 0) return body.slice(start, clampedEnd);
    const chunks: string[] = [];
    let cursor = start;
    for (const ex of sorted) {
      const exStart = Math.max(start, ex.start);
      const exEnd = Math.min(clampedEnd, ex.end);
      if (exStart > cursor) chunks.push(body.slice(cursor, exStart));
      if (exEnd > cursor) cursor = exEnd;
    }
    if (cursor < clampedEnd) chunks.push(body.slice(cursor, clampedEnd));
    return chunks.join('\n');
  };

  // Cover EVERY visible byte outside named sections (leading intro, inter-section gaps, and trailing prose)
  const coveredIntervals = chosen
    .map((s) => ({ start: s.start, end: Math.max(s.start, s.end) }))
    .filter((r) => r.end > r.start);
  const introHtml = chosen.length > 0 ? sliceExcluding(0, len, coveredIntervals) : body;

  const sections = chosen.map((sec, index) => {
    const nestedChildren = chosen
      .filter((other, otherIdx) => otherIdx !== index && other.start > sec.start && other.end <= sec.end)
      .map((other) => ({ start: other.start, end: Math.max(other.start, other.end) }));
    return {
      index,
      title: sec.title,
      html: sliceExcluding(sec.start, sec.end, nestedChildren),
      ...(sec.impulseSlot ? { impulseSlot: sec.impulseSlot } : {}),
    };
  });

  return { introHtml, sections };
}

interface ExtractedBlocks {
  /** Text block fingerprints in document order (p, li, tr, h1, h3, h4, blockquote, pre, dt, dd, summary, .kpi). */
  textBlocks: Array<{ fingerprint: string; text: string }>;
  /** `<figure>` digests in document order (0-based ordinal matches DOM `<figure>` elements inside the section). */
  figureDigests: Array<{ index: number; digest: string; label?: string }>;
  /** Standalone `<svg>` digests (outside `<figure>`) in document order. */
  svgDigests: Array<{ index: number; digest: string }>;
  /** Impulse interactive walkthrough fingerprints (`data-pharos-impulse-hash` / poster attributes) in document order. */
  impulseDigests: Array<{ digest: string; slot?: string }>;
  /** Overall normalized content digest of the slice so even attribute/deletion-only edits are detected. */
  contentDigest: string;
}

/**
 * Extracts normalized logical blocks from an HTML slice (intro or single section)
 * without requiring a DOM. Matches the iframe bridge's block matching algorithm 1:1.
 */
function extractBlocksFromSlice(sliceHtml: string): ExtractedBlocks {
  const textSlots: Array<{ fingerprint: string; text: string } | null> = [];
  const figureDigests: Array<{ index: number; digest: string; label?: string }> = [];
  const svgDigests: Array<{ index: number; digest: string }> = [];
  const impulseDigests: Array<{ digest: string; slot?: string }> = [];
  const digestParts: string[] = [];

  const len = sliceHtml.length;
  let i = 0;
  let navDepth = 0;
  let templateDepth = 0;
  let hiddenTag: string | null = null;
  let hiddenDepth = 0;

  // Active atomic capture states (slotIndex reserves opening-tag document order!)
  interface ActiveTextCapture {
    kind: 'atomic' | 'li' | 'leaf';
    tagName: string;
    depth: number;
    slotIndex: number;
    chunks: string[];
    /** For `li`: depth inside nested `ul`/`ol` whose text is excluded from this `li`'s own fingerprint. */
    nestedListDepth: number;
  }
  const textStack: ActiveTextCapture[] = [];

  function pushTextCapture(kind: ActiveTextCapture['kind'], tagName: string): void {
    const slotIndex = textSlots.length;
    textSlots.push(null);
    textStack.push({
      kind,
      tagName,
      depth: 1,
      slotIndex,
      chunks: [],
      nestedListDepth: 0,
    });
  }

  let figureDepth = 0;
  let figureStart = -1;
  let svgDepth = 0;
  let svgStart = -1;

  function activeAtomic(): boolean {
    return textStack.some((t) => t.kind === 'atomic');
  }

  function appendTextChunk(chunk: string): void {
    if (!chunk) return;
    digestParts.push(chunk);
    for (let s = 0; s < textStack.length; s++) {
      const cap = textStack[s]!;
      if (cap.kind === 'li' && cap.nestedListDepth > 0) continue;
      cap.chunks.push(chunk);
    }
  }

  function emitSpacing(tagName: string): void {
    if (!SPACING_TAGS.has(tagName)) return;
    digestParts.push(' ');
    for (let s = 0; s < textStack.length; s++) {
      const cap = textStack[s]!;
      if (cap.kind === 'li' && cap.nestedListDepth > 0) continue;
      cap.chunks.push(' ');
    }
  }

  function finishTextCapture(cap: ActiveTextCapture): void {
    const norm = normalizePlainText(cap.chunks.join(''));
    if (!norm) return;
    textSlots[cap.slotIndex] = {
      fingerprint: hashNormalizedBlockText(norm),
      text: detachString(norm),
    };
  }

  while (i < len) {
    const lt = sliceHtml.indexOf('<', i);
    if (lt === -1) {
      if (navDepth === 0 && templateDepth === 0 && hiddenDepth === 0 && figureDepth === 0 && svgDepth === 0) {
        appendTextChunk(sliceHtml.slice(i));
      }
      break;
    }

    if (lt > i && navDepth === 0 && templateDepth === 0 && hiddenDepth === 0 && figureDepth === 0 && svgDepth === 0) {
      appendTextChunk(sliceHtml.slice(i, lt));
    }

    if (sliceHtml.startsWith('<!--', lt)) {
      const endComment = sliceHtml.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Closing tag
    if (lt + 1 < len && sliceHtml.charCodeAt(lt + 1) === 47 /* '/' */) {
      let k = lt + 2;
      while (k < len && isTagNameChar(sliceHtml.charCodeAt(k))) k++;
      const closeName = sliceHtml.slice(lt + 2, k).toLowerCase();
      const gt = sliceHtml.indexOf('>', k);
      const closeEnd = gt === -1 ? len : gt + 1;
      i = closeEnd;

      if (closeName === 'template' && templateDepth > 0) {
        templateDepth--;
        continue;
      }
      if (templateDepth > 0) continue;

      if (closeName === 'nav' && navDepth > 0) {
        navDepth--;
        continue;
      }
      if (navDepth > 0) continue;

      if (hiddenDepth > 0) {
        if (closeName === hiddenTag) {
          hiddenDepth--;
          if (hiddenDepth === 0) hiddenTag = null;
        }
        continue;
      }

      if (figureDepth > 0) {
        if (closeName === 'figure') {
          figureDepth--;
          if (figureDepth === 0 && figureStart !== -1) {
            const rawFig = sliceHtml.slice(figureStart, closeEnd);
            const figDigest = normalizeMarkupDigest(rawFig);
            const capMatch = /<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i.exec(rawFig);
            const capText = capMatch
              ? normalizePlainText(capMatch[1]!.replace(/<[^>]+>/g, ' '))
              : undefined;
            figureDigests.push({
              index: figureDigests.length,
              digest: figDigest,
              label: capText ? detachString(capText) : undefined,
            });
            digestParts.push(` [fig:${figDigest}] `);
            figureStart = -1;
          }
        }
        continue;
      }

      if (svgDepth > 0) {
        if (closeName === 'svg') {
          svgDepth--;
          if (svgDepth === 0 && svgStart !== -1) {
            const rawSvg = sliceHtml.slice(svgStart, closeEnd);
            const sDigest = normalizeMarkupDigest(rawSvg);
            svgDigests.push({ index: svgDigests.length, digest: sDigest });
            digestParts.push(` [svg:${sDigest}] `);
            svgStart = -1;
          }
        }
        continue;
      }

      emitSpacing(closeName);

      // Update nested list depth on ancestor `li` captures
      if (closeName === 'ul' || closeName === 'ol') {
        for (let s = 0; s < textStack.length; s++) {
          const cap = textStack[s]!;
          if (cap.kind === 'li' && cap.nestedListDepth > 0) {
            cap.nestedListDepth--;
          }
        }
      }

      // Close matching top-most text capture
      for (let s = textStack.length - 1; s >= 0; s--) {
        const cap = textStack[s]!;
        if (cap.tagName === closeName) {
          cap.depth--;
          if (cap.depth <= 0) {
            textStack.splice(s, 1);
            finishTextCapture(cap);
          }
          break;
        }
      }
      continue;
    }

    // Declaration / PI
    if (lt + 1 < len) {
      const nextCh = sliceHtml.charCodeAt(lt + 1);
      if (nextCh === 33 /* '!' */ || nextCh === 63 /* '?' */) {
        const gt = sliceHtml.indexOf('>', lt + 2);
        i = gt === -1 ? len : gt + 1;
        continue;
      }
    }

    const openTag = parseOpenTag(sliceHtml, lt);
    if (!openTag) {
      if (navDepth === 0 && templateDepth === 0 && hiddenDepth === 0 && figureDepth === 0 && svgDepth === 0) {
        appendTextChunk('<');
      }
      i = lt + 1;
      continue;
    }

    i = openTag.endIndex;
    const isVoid = openTag.selfClosing || VOID_TAGS.has(openTag.tagName);

    if (openTag.tagName === 'template') {
      if (!isVoid) templateDepth++;
      continue;
    }
    if (templateDepth > 0) continue;

    // Inside `<figure>` keep scanning tags (including `<script type="application/json">`) until `</figure>`
    if (figureDepth > 0) {
      if (openTag.tagName === 'script' || openTag.tagName === 'style') {
        if (!openTag.selfClosing) i = findRawTextClose(sliceHtml, i, openTag.tagName).closeEnd;
      } else if (openTag.tagName === 'figure' && !isVoid) {
        figureDepth++;
      }
      continue;
    }

    if (svgDepth > 0) {
      if (openTag.tagName === 'svg' && !isVoid) svgDepth++;
      continue;
    }

    if (openTag.tagName === 'script' || openTag.tagName === 'style') {
      if (!openTag.selfClosing) i = findRawTextClose(sliceHtml, i, openTag.tagName).closeEnd;
      continue;
    }

    if (openTag.tagName === 'nav') {
      if (!isVoid) navDepth++;
      continue;
    }
    if (navDepth > 0) continue;

    if (hiddenDepth > 0) {
      if (!isVoid && openTag.tagName === hiddenTag) hiddenDepth++;
      continue;
    }

    const tagHidden = isStaticHidden(openTag.attrs);
    if (tagHidden) {
      if (!isVoid) {
        hiddenTag = openTag.tagName;
        hiddenDepth = 1;
      }
      continue;
    }

    // Track Impulse interactive walkthrough fingerprints so replacing a player or poster surfaces in structural diffs
    const impulseHash = openTag.attrs.get('data-pharos-impulse-hash')?.trim() ?? '';
    const impulseSlot = openTag.attrs.get('data-pharos-impulse-slot')?.trim() || undefined;
    const isImpulseHost = openTag.attrs.has('data-pharos-impulse') || Boolean(impulseHash);
    if (isImpulseHost) {
      const poster = openTag.attrs.get('data-pharos-poster')?.trim() ?? '';
      const posterMobile = openTag.attrs.get('data-pharos-poster-mobile')?.trim() ?? '';
      const digest = `${impulseHash}|${poster}|${posterMobile}`;
      impulseDigests.push({ digest, ...(impulseSlot ? { slot: impulseSlot } : {}) });
      digestParts.push(` [impulse:${digest}] `);
    }

    // Track standalone media attributes in contentDigest so swapped images/videos mark the section modified
    if (openTag.tagName === 'img' || openTag.tagName === 'video' || openTag.tagName === 'audio') {
      const src = openTag.attrs.get('src') ?? '';
      const alt = openTag.attrs.get('alt') ?? '';
      digestParts.push(` [${openTag.tagName}:${src}|${alt}] `);
    }

    if (openTag.tagName === 'figure' && !isVoid) {
      figureDepth = 1;
      figureStart = lt;
      continue;
    }

    if (openTag.tagName === 'svg' && !isVoid) {
      svgDepth = 1;
      svgStart = lt;
      continue;
    }

    emitSpacing(openTag.tagName);

    // Track nested `ul`/`ol` inside `li`
    if ((openTag.tagName === 'ul' || openTag.tagName === 'ol') && !isVoid) {
      for (let s = 0; s < textStack.length; s++) {
        if (textStack[s]!.kind === 'li') textStack[s]!.nestedListDepth++;
      }
    }

    // Check if this tag opens a new block capture or nests inside an existing capture of the same tag
    const inAtomic = activeAtomic();
    const inLiOwn = textStack.some((t) => t.kind === 'li' && t.nestedListDepth === 0);

    // Increment depth for matching ancestor captures (e.g. `<div>` inside `<div class="kpi">`)
    let incrementedSameTag = false;
    if (!isVoid) {
      for (let s = textStack.length - 1; s >= 0; s--) {
        if (textStack[s]!.tagName === openTag.tagName && !(openTag.tagName === 'li' && textStack[s]!.nestedListDepth > 0)) {
          textStack[s]!.depth++;
          incrementedSameTag = true;
          break;
        }
      }
    }
    if (incrementedSameTag) continue;

    if (isVoid || inAtomic) continue;

    if (
      openTag.tagName === 'tr' ||
      openTag.tagName === 'pre' ||
      openTag.tagName === 'blockquote' ||
      (openTag.tagName === 'div' && hasClassToken(openTag.attrs, 'kpi'))
    ) {
      pushTextCapture('atomic', openTag.tagName);
      continue;
    }

    if (openTag.tagName === 'li') {
      pushTextCapture('li', 'li');
      continue;
    }

    if (!inLiOwn && LEAF_TEXT_BLOCK_TAGS.has(openTag.tagName)) {
      pushTextCapture('leaf', openTag.tagName);
    }
  }

  // Flush any unclosed captures cleanly
  while (textStack.length > 0) {
    finishTextCapture(textStack.pop()!);
  }

  const textBlocks = textSlots.filter(
    (entry): entry is { fingerprint: string; text: string } => entry !== null,
  );
  const normalizedAll = normalizePlainText(digestParts.join(''));
  return {
    textBlocks,
    figureDigests,
    svgDigests,
    impulseDigests,
    contentDigest: hashReportHtml(normalizedAll),
  };
}

interface SliceDiffResult {
  changed: boolean;
  changedBlockCount: number;
  removedBlockCount: number;
  changedBlockFingerprints: string[];
  changedFigureIndices: number[];
  changedSvgIndices: number[];
  preview?: string;
}

/**
 * Sequence-aware matching via Longest Common Subsequence (LCS) with common prefix/suffix
 * trimming. Returns the set of 0-based indices in `currKeys` that align to `prevKeys`,
 * so prepending/replacing a duplicate paragraph highlights the newly changed occurrence
 * rather than an unchanged later copy.
 */
function lcsMatchedCurrIndices(prevKeys: readonly string[], currKeys: readonly string[]): Set<number> {
  const matched = new Set<number>();
  const m = prevKeys.length;
  const n = currKeys.length;
  if (m === 0 || n === 0) return matched;

  let start = 0;
  while (start < m && start < n && prevKeys[start] === currKeys[start]) {
    matched.add(start);
    start++;
  }
  let pEnd = m;
  let cEnd = n;
  while (pEnd > start && cEnd > start && prevKeys[pEnd - 1] === currKeys[cEnd - 1]) {
    matched.add(cEnd - 1);
    pEnd--;
    cEnd--;
  }

  const pLen = pEnd - start;
  const cLen = cEnd - start;
  if (pLen === 0 || cLen === 0) return matched;

  // Guard memory/time on unusually massive flat slices (> 250 inner blocks)
  if (pLen * cLen > 62_500) {
    const counts = new Map<string, number>();
    for (let i = start; i < pEnd; i++) {
      const k = prevKeys[i]!;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    for (let j = start; j < cEnd; j++) {
      const k = currKeys[j]!;
      const rem = counts.get(k) ?? 0;
      if (rem > 0) {
        counts.set(k, rem - 1);
        matched.add(j);
      }
    }
    return matched;
  }

  const stride = cLen + 1;
  const dp = new Uint32Array((pLen + 1) * stride);
  for (let i = pLen - 1; i >= 0; i--) {
    const pKey = prevKeys[start + i]!;
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    for (let j = cLen - 1; j >= 0; j--) {
      if (pKey === currKeys[start + j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1]! + 1;
      } else {
        const down = dp[nextRowOff + j]!;
        const right = dp[rowOff + j + 1]!;
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < pLen && j < cLen) {
    if (prevKeys[start + i] === currKeys[start + j]) {
      matched.add(start + j);
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
      i++;
    } else {
      j++;
    }
  }
  return matched;
}

function diffExtractedBlocks(prev: ExtractedBlocks, curr: ExtractedBlocks): SliceDiffResult {
  const prevTextKeys = prev.textBlocks.map((b) => b.fingerprint);
  const currTextKeys = curr.textBlocks.map((b) => b.fingerprint);
  const matchedTextCurr = lcsMatchedCurrIndices(prevTextKeys, currTextKeys);

  const seenCurrOcc = new Map<string, number>();
  const changedFpSet = new Set<string>();
  const changedBlockFingerprints: string[] = [];
  let changedTextCount = 0;
  let preview: string | undefined;

  for (let idx = 0; idx < curr.textBlocks.length; idx++) {
    const b = curr.textBlocks[idx]!;
    const occ = seenCurrOcc.get(b.fingerprint) ?? 0;
    seenCurrOcc.set(b.fingerprint, occ + 1);
    if (!matchedTextCurr.has(idx)) {
      changedTextCount++;
      if (!preview) preview = truncatePreview(b.text);
      const occKey = `${b.fingerprint}#${occ}`;
      if (
        !changedFpSet.has(occKey) &&
        changedBlockFingerprints.length < MAX_DIFF_FINGERPRINTS_PER_SECTION
      ) {
        changedFpSet.add(occKey);
        changedBlockFingerprints.push(occKey);
      }
    }
  }

  let removedBlockCount = Math.max(0, prev.textBlocks.length - matchedTextCurr.size);

  // Sequence-aware figure comparison
  const matchedFigCurr = lcsMatchedCurrIndices(
    prev.figureDigests.map((f) => f.digest),
    curr.figureDigests.map((f) => f.digest),
  );
  const changedFigureIndices: number[] = [];
  for (let idx = 0; idx < curr.figureDigests.length; idx++) {
    if (!matchedFigCurr.has(idx)) {
      const f = curr.figureDigests[idx]!;
      changedFigureIndices.push(f.index);
      if (!preview && f.label) preview = truncatePreview(f.label);
    }
  }
  removedBlockCount += Math.max(0, prev.figureDigests.length - matchedFigCurr.size);

  // Sequence-aware standalone SVG comparison
  const matchedSvgCurr = lcsMatchedCurrIndices(
    prev.svgDigests.map((s) => s.digest),
    curr.svgDigests.map((s) => s.digest),
  );
  const changedSvgIndices: number[] = [];
  for (let idx = 0; idx < curr.svgDigests.length; idx++) {
    if (!matchedSvgCurr.has(idx)) {
      changedSvgIndices.push(curr.svgDigests[idx]!.index);
    }
  }
  removedBlockCount += Math.max(0, prev.svgDigests.length - matchedSvgCurr.size);

  // Sequence-aware Impulse walkthrough comparison
  const matchedImpulseCurr = lcsMatchedCurrIndices(
    prev.impulseDigests.map((p) => p.digest),
    curr.impulseDigests.map((p) => p.digest),
  );
  let changedImpulseCount = 0;
  for (let idx = 0; idx < curr.impulseDigests.length; idx++) {
    if (!matchedImpulseCurr.has(idx)) {
      changedImpulseCount++;
    }
  }
  const removedImpulseCount = Math.max(0, prev.impulseDigests.length - matchedImpulseCurr.size);
  removedBlockCount += removedImpulseCount;
  if (!preview && (changedImpulseCount > 0 || removedImpulseCount > 0)) {
    preview = 'Interactive walkthrough updated';
  }

  const changedBlockCount =
    changedTextCount +
    changedFigureIndices.length +
    changedSvgIndices.length +
    changedImpulseCount;
  const changed =
    changedBlockCount > 0 ||
    removedBlockCount > 0 ||
    prev.contentDigest !== curr.contentDigest;

  return {
    changed,
    changedBlockCount,
    removedBlockCount,
    changedBlockFingerprints,
    changedFigureIndices,
    changedSvgIndices,
    preview,
  };
}

function buildSectionKey(title: string, seenCounts: Map<string, number>): string {
  const base = title.toLowerCase().replace(/\s+/g, ' ').trim();
  const occ = (seenCounts.get(base) ?? 0) + 1;
  seenCounts.set(base, occ);
  return occ === 1 ? base : `${base}#${occ}`;
}

export interface ComputeReportRevisionDiffOptions {
  fromRevision: number;
  toRevision: number;
  fromUpdatedAt?: string;
  toUpdatedAt?: string;
  previousTitle?: string;
  currentTitle?: string;
  previousTakeaway?: string;
  currentTakeaway?: string;
}

/**
 * Computes a deterministic, DOM-free structural diff between two HTML revisions of a report.
 * Identifies added, modified, and removed sections plus exact block-level fingerprints so
 * the report reader can highlight only what actually changed inside the sandboxed iframe.
 */
export function computeReportRevisionDiff(
  previousHtml: string,
  currentHtml: string,
  opts: ComputeReportRevisionDiffOptions,
): ReportRevisionDiff {
  const prevTitle = opts.previousTitle?.trim();
  const currTitle = opts.currentTitle?.trim();
  const titleChanged = Boolean(prevTitle && currTitle && prevTitle !== currTitle);

  const prevTakeaway = opts.previousTakeaway?.trim();
  const currTakeaway = opts.currentTakeaway?.trim();
  const takeawayChanged = Boolean(prevTakeaway && currTakeaway && prevTakeaway !== currTakeaway);

  const normalizeBoardBlock = (raw: string | null): string => {
    if (!raw) return '';
    try {
      return JSON.stringify(JSON.parse(raw));
    } catch {
      return raw.replace(/\s+/g, ' ').trim();
    }
  };
  const boardChanged =
    normalizeBoardBlock(extractBoardBlockFromHtml(previousHtml)) !==
    normalizeBoardBlock(extractBoardBlockFromHtml(currentHtml));

  const prevParsed = splitReportIntoSections(previousHtml);
  const currParsed = splitReportIntoSections(currentHtml);

  const prevIntroBlocks = extractBlocksFromSlice(prevParsed.introHtml);
  const currIntroBlocks = extractBlocksFromSlice(currParsed.introHtml);
  const introDiff = diffExtractedBlocks(prevIntroBlocks, currIntroBlocks);

  const resolveSectionMatchKey = (
    sec: { title: string; impulseSlot?: string },
    blocks: ExtractedBlocks,
    titleKey: string,
    seenSlots: Set<string>,
  ): string => {
    const slot = sec.impulseSlot ?? blocks.impulseDigests.find((d) => d.slot)?.slot;
    if (slot) {
      const candidate = `impulse-slot:${slot.toLowerCase()}`;
      if (!seenSlots.has(candidate)) {
        seenSlots.add(candidate);
        return candidate;
      }
    }
    return titleKey;
  };

  const prevSeen = new Map<string, number>();
  const prevSeenSlots = new Set<string>();
  const prevSectionMap = new Map<string, { title: string; blocks: ExtractedBlocks }>();
  for (const sec of prevParsed.sections) {
    const titleKey = buildSectionKey(sec.title, prevSeen);
    const blocks = extractBlocksFromSlice(sec.html);
    const matchKey = resolveSectionMatchKey(sec, blocks, titleKey, prevSeenSlots);
    prevSectionMap.set(matchKey, {
      title: sec.title,
      blocks,
    });
  }

  const currSeen = new Map<string, number>();
  const currSeenSlots = new Set<string>();
  const matchedPrevKeys = new Set<string>();
  const sections: ReportSectionDiff[] = [];
  let addedSections = 0;
  let modifiedSections = 0;

  for (const sec of currParsed.sections) {
    const key = buildSectionKey(sec.title, currSeen);
    const currBlocks = extractBlocksFromSlice(sec.html);
    const matchKey = resolveSectionMatchKey(sec, currBlocks, key, currSeenSlots);
    const prevSec = prevSectionMap.get(matchKey);

    if (!prevSec) {
      addedSections++;
      const totalBlocks =
        currBlocks.textBlocks.length +
        currBlocks.figureDigests.length +
        currBlocks.svgDigests.length +
        currBlocks.impulseDigests.length;
      const secTitleLower = sec.title.toLowerCase();
      const previewBlock =
        currBlocks.textBlocks.find((b) => b.text.toLowerCase() !== secTitleLower) ??
        currBlocks.textBlocks[0];
      const firstPreview = previewBlock?.text
        ? truncatePreview(previewBlock.text)
        : currBlocks.figureDigests.find((f) => f.label)?.label
          ? truncatePreview(currBlocks.figureDigests.find((f) => f.label)!.label!)
          : currBlocks.impulseDigests.length > 0
            ? 'Interactive walkthrough'
            : undefined;
      sections.push({
        sectionIndex: sec.index,
        titleKey: key,
        title: sec.title,
        kind: 'added',
        changedBlockCount: totalBlocks,
        removedBlockCount: 0,
        changedBlockFingerprints: [],
        changedFigureIndices: [],
        changedSvgIndices: [],
        ...(firstPreview ? { preview: firstPreview } : {}),
      });
      continue;
    }

    matchedPrevKeys.add(matchKey);
    const secDiff = diffExtractedBlocks(prevSec.blocks, currBlocks);
    if (secDiff.changed) {
      modifiedSections++;
      sections.push({
        sectionIndex: sec.index,
        titleKey: key,
        title: sec.title,
        kind: 'modified',
        changedBlockCount: secDiff.changedBlockCount,
        removedBlockCount: secDiff.removedBlockCount,
        changedBlockFingerprints: secDiff.changedBlockFingerprints,
        changedFigureIndices: secDiff.changedFigureIndices,
        changedSvgIndices: secDiff.changedSvgIndices,
        ...(secDiff.preview ? { preview: secDiff.preview } : {}),
      });
    }
  }

  const removedSections: string[] = [];
  for (const [key, prevSec] of prevSectionMap.entries()) {
    if (!matchedPrevKeys.has(key)) {
      removedSections.push(prevSec.title);
    }
  }

  const hasChanges =
    titleChanged ||
    takeawayChanged ||
    boardChanged ||
    introDiff.changed ||
    sections.length > 0 ||
    removedSections.length > 0;

  return {
    fromRevision: opts.fromRevision,
    toRevision: opts.toRevision,
    ...(opts.fromUpdatedAt ? { fromUpdatedAt: opts.fromUpdatedAt } : {}),
    ...(opts.toUpdatedAt ? { toUpdatedAt: opts.toUpdatedAt } : {}),
    hasChanges,
    titleChanged,
    ...(titleChanged && prevTitle ? { previousTitle: prevTitle } : {}),
    ...(titleChanged && currTitle ? { currentTitle: currTitle } : {}),
    takeawayChanged,
    ...(takeawayChanged && prevTakeaway ? { previousTakeaway: prevTakeaway } : {}),
    ...(takeawayChanged && currTakeaway ? { currentTakeaway: currTakeaway } : {}),
    boardChanged,
    introChanged: introDiff.changed,
    introChangedBlockCount: introDiff.changedBlockCount,
    introRemovedBlockCount: introDiff.removedBlockCount,
    introChangedBlockFingerprints: introDiff.changedBlockFingerprints,
    introChangedFigureIndices: introDiff.changedFigureIndices,
    introChangedSvgIndices: introDiff.changedSvgIndices,
    ...(introDiff.preview ? { introPreview: introDiff.preview } : {}),
    addedSections,
    modifiedSections,
    removedSections,
    sections,
  };
}
