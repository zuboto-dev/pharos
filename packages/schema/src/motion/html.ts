import {
  buildCompiledFigureOpenTag,
  extractDeclarativeFigureParts,
  injectDeclarativeStyle,
  parseHtmlOpenTagAttrs,
  scanDeclarativeFigureBlocks,
  stripTagsPlain,
  type ExtractedFigureParts,
  type ScannedFigureBlock,
} from '../declarative-html.js';
import { PHAROS_MOTION_STYLE, renderMotionBrief } from './render.js';
import {
  isMotionType,
  MOTION_LIMITS,
  MOTION_TYPES,
  parseMotionSpec,
  type MotionType,
  type TypedMotionSpec,
} from './schema.js';

export type MotionValidationResult = { ok: true; count: number } | { ok: false; errors: string[] };

const MOTION_ATTR = 'data-pharos-motion';
const MOTION_COMPILED_ATTR = 'data-pharos-motion-compiled';
const MOTION_STYLE_TAG_RE = /<style\b[^>]*\bdata-pharos-motion-style\s*=\s*["']?1["']?[^>]*>/i;

export const DISALLOWED_MOTION_SLIDESHOW_ERROR =
  'Declarative slideshow blocks (<figure data-pharos-motion>) are disabled in Pharos. Embed a real narrated Impulse video (impulse-pharos-video / pharos impulse build + pharos impulse embed) or a rendered <video> clip instead.';

const INERT_OR_RAW_MOTION_SKIP_TAGS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'template',
  'pre',
  'code',
]);

function findTagEndQuoteAware(html: string, start: number): number {
  let quote: '"' | "'" | '' = '';
  for (let i = start + 1; i < html.length; i += 1) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Linear O(n) check for live declarative or pre-compiled slideshow elements
 * (`data-pharos-motion`, `data-pharos-motion-compiled`, or `data-pharos-mo`),
 * ignoring HTML comments and inert `<script>`/`<style>`/`<textarea>`/`<template>`/`<pre>`/`<code>` blocks
 * while respecting foreign `<svg>`/`<math>` self-closing tags such as `<svg><title/></svg>`.
 */
export function hasLiveMotionSlideshowMarkup(html: string): boolean {
  const len = html.length;
  let i = 0;
  let templateDepth = 0;
  let preDepth = 0;
  let codeDepth = 0;
  let foreignDepth = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }
    const tagMatch = /^<(\/?)([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(html.slice(lt, lt + 40));
    if (!tagMatch) {
      i = lt + 1;
      continue;
    }
    const isClose = tagMatch[1] === '/';
    const tagName = tagMatch[2]!.toLowerCase();
    const tagEnd = findTagEndQuoteAware(html, lt);
    if (tagEnd === -1) break;
    const selfClosing = !isClose && html[tagEnd - 1] === '/';

    if (tagName === 'svg' || tagName === 'math') {
      if (isClose) foreignDepth = Math.max(0, foreignDepth - 1);
      else if (!selfClosing) foreignDepth += 1;
      i = tagEnd + 1;
      continue;
    }
    if (tagName === 'template') {
      if (isClose) templateDepth = Math.max(0, templateDepth - 1);
      else templateDepth += 1;
      i = tagEnd + 1;
      continue;
    }
    if (tagName === 'pre') {
      if (isClose) preDepth = Math.max(0, preDepth - 1);
      else preDepth += 1;
      i = tagEnd + 1;
      continue;
    }
    if (tagName === 'code') {
      if (isClose) codeDepth = Math.max(0, codeDepth - 1);
      else codeDepth += 1;
      i = tagEnd + 1;
      continue;
    }

    if (
      !isClose &&
      (tagName === 'script' || tagName === 'style' || tagName === 'textarea' || tagName === 'title')
    ) {
      if (foreignDepth > 0 && selfClosing) {
        i = tagEnd + 1;
        continue;
      }
      const closeRe = new RegExp(`</${tagName}(?=[\\s/>])[^>]*>`, 'gi');
      closeRe.lastIndex = tagEnd + 1;
      const closeMatch = closeRe.exec(html);
      i = closeMatch ? closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    if (
      !isClose &&
      templateDepth === 0 &&
      preDepth === 0 &&
      codeDepth === 0 &&
      !INERT_OR_RAW_MOTION_SKIP_TAGS.has(tagName)
    ) {
      const openTag = html.slice(lt, tagEnd + 1);
      if (/data-pharos-(?:motion|mo)/i.test(openTag)) {
        const attrs = parseHtmlOpenTagAttrs(openTag);
        for (const attr of attrs) {
          if (
            attr.name === MOTION_ATTR ||
            attr.name === MOTION_COMPILED_ATTR ||
            attr.name === 'data-pharos-mo'
          ) {
            return true;
          }
        }
      }
    }

    i = tagEnd + 1;
  }
  return false;
}

/**
 * Refreshes an existing `<style data-pharos-motion-style="1">...</style>` block in-place
 * (skipping HTML comments and `<script>` bodies so literal text is never mutated) or injects
 * `PHAROS_MOTION_STYLE` once if absent. Strictly idempotent.
 */
function refreshOrInjectMotionStyle(html: string): string {
  const len = html.length;
  let i = 0;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }
    const tagMatch = /^<([a-z][a-z0-9-]*)(?=[\s/>])/i.exec(html.slice(lt, lt + 24));
    if (!tagMatch) {
      i = lt + 1;
      continue;
    }
    const tagName = tagMatch[1]!.toLowerCase();
    let pos = lt + 1 + tagName.length;
    let quote: '"' | "'" | null = null;
    while (pos < len) {
      const ch = html[pos]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      pos += 1;
    }
    if (pos >= len) break;
    const tagEnd = pos + 1;
    const openTag = html.slice(lt, tagEnd);
    if (tagName === 'script' || tagName === 'style') {
      const closeRe = new RegExp(`</${tagName}(?:[\\s/>]|$)`, 'gi');
      closeRe.lastIndex = tagEnd;
      const closeMatch = closeRe.exec(html);
      const closeGt = closeMatch ? html.indexOf('>', closeMatch.index + 2 + tagName.length) : -1;
      const blockEnd = closeGt === -1 ? len : closeGt + 1;
      if (tagName === 'style' && MOTION_STYLE_TAG_RE.test(openTag)) {
        return `${html.slice(0, lt)}${PHAROS_MOTION_STYLE}${html.slice(blockEnd)}`;
      }
      i = blockEnd;
      continue;
    }
    i = tagEnd;
  }
  return injectDeclarativeStyle(html, /(?!)/, PHAROS_MOTION_STYLE);
}

function parseBlock(
  block: ScannedFigureBlock,
  ordinal: number,
):
  | { ok: true; typed: TypedMotionSpec; parts: ExtractedFigureParts }
  | { ok: false; errors: string[] } {
  const prefix = `Motion #${ordinal}`;
  if (block.end === -1) {
    const label = block.rawType || 'unknown';
    return {
      ok: false,
      errors: [
        `${prefix} (${label}): Unclosed <figure ${MOTION_ATTR}="${label}"> block (missing </figure>).`,
      ],
    };
  }

  const normalizedType = (block.rawType.trim() || 'brief').toLowerCase();
  if (!isMotionType(normalizedType)) {
    return {
      ok: false,
      errors: [
        `${prefix}: Unknown motion preset "${block.rawType}". Supported presets: ${MOTION_TYPES.join(', ')}.`,
      ],
    };
  }
  const type: MotionType = normalizedType;
  const parts = extractDeclarativeFigureParts(block.innerHtml, MOTION_ATTR, type);
  if (parts.error) {
    return { ok: false, errors: [`${prefix} (${type}): ${parts.error}`] };
  }

  if (!parts.rawJson) {
    return {
      ok: false,
      errors: [
        `${prefix} (${type}): Missing JSON spec inside <figure ${MOTION_ATTR}="${type}">. Provide a JSON object or <script type="application/json">{...}</script>.`,
      ],
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(parts.rawJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'syntax error';
    return {
      ok: false,
      errors: [`${prefix} (${type}): Invalid JSON — ${msg}.`],
    };
  }

  const result = parseMotionSpec(type, parsedJson);
  if (!result.ok) {
    return {
      ok: false,
      errors: result.errors.map((e) => `${prefix} (${type}): ${e}`),
    };
  }

  return { ok: true, typed: result.value, parts };
}

/** Returns true when the HTML contains at least one declarative `<figure data-pharos-motion="...">` block. */
export function hasDeclarativeMotions(html: string): boolean {
  return scanDeclarativeFigureBlocks(html, MOTION_ATTR, MOTION_COMPILED_ATTR).length > 0;
}

const MAX_REPORT_MOTION_ERRORS = 25;

/**
 * Validates report HTML against Pharos's slideshow policy.
 * Declarative `<figure data-pharos-motion="...">` and pre-compiled `data-pharos-mo`
 * slideshows are disabled for new publications — agents must embed real narrated Impulse
 * videos or rendered `<video>` clips instead. Legacy already-stored reports continue to
 * render via `compileReportMotions`.
 */
export function validateReportMotions(html: string): MotionValidationResult {
  if (hasLiveMotionSlideshowMarkup(html)) {
    return {
      ok: false,
      errors: [DISALLOWED_MOTION_SLIDESHOW_ERROR],
    };
  }
  return { ok: true, count: 0 };
}

/**
 * Deterministically compiles every valid declarative `<figure data-pharos-motion="...">`
 * block in an HTML report into an interactive, dark-mode-aware Swiss kinetic player
 * while preserving `<figcaption>` elements and injecting the motion stylesheet once.
 * Strictly idempotent.
 */
export function compileReportMotions(html: string): string {
  const blocks = scanDeclarativeFigureBlocks(html, MOTION_ATTR, MOTION_COMPILED_ATTR);
  if (blocks.length === 0) return html;

  let out = '';
  let cursor = 0;
  let compiledAny = false;
  let ordinal = 0;

  for (const block of blocks) {
    ordinal += 1;
    if (block.compiled || block.end === -1) continue;

    const parsed = parseBlock(block, ordinal);
    if (!parsed.ok) continue;

    const captionText = parsed.parts.figcaptionHtml
      ? stripTagsPlain(parsed.parts.figcaptionHtml)
      : undefined;
    const rendered = renderMotionBrief(parsed.typed, {
      ...(captionText && !parsed.typed.spec.title ? { ariaLabel: captionText } : {}),
    });

    const openTag = buildCompiledFigureOpenTag(block.openTag, 'pharos-mo', MOTION_COMPILED_ATTR);
    const caption = parsed.parts.figcaptionHtml ?? '';
    const inner =
      caption && parsed.parts.captionPosition === 'before'
        ? `${caption}\n${rendered}`
        : caption
          ? `${rendered}\n${caption}`
          : rendered;

    out += html.slice(cursor, block.start);
    out += `${openTag}\n${inner}\n</figure>`;
    cursor = block.end;
    compiledAny = true;
  }

  if (!compiledAny) {
    if (!blocks.some((b) => b.compiled)) return html;
    return refreshOrInjectMotionStyle(html);
  }
  out += html.slice(cursor);
  return refreshOrInjectMotionStyle(out);
}

/**
 * Strips raw JSON payloads inside uncompiled `<figure data-pharos-motion="...">` blocks
 * while retaining the `<figure>` element and any `<figcaption>`, so report quality linting
 * counts declarative motion briefs as visuals without inspecting raw JSON strings.
 */
export function stripDeclarativeMotionPayloads(html: string): string {
  const blocks = scanDeclarativeFigureBlocks(html, MOTION_ATTR, MOTION_COMPILED_ATTR);
  if (blocks.length === 0) return html;

  let out = '';
  let cursor = 0;
  let changed = false;

  for (const block of blocks) {
    if (block.compiled || block.end === -1) continue;
    const parts = extractDeclarativeFigureParts(block.innerHtml, MOTION_ATTR, block.rawType);
    out += html.slice(cursor, block.start);
    out += `${block.openTag}${parts.figcaptionHtml ?? ''}</figure>`;
    cursor = block.end;
    changed = true;
  }

  if (!changed) return html;
  out += html.slice(cursor);
  return out;
}

/**
 * Extracts referenced Pharos file IDs (`audioFileId`, `posterFileId`, scene `imageFileId`,
 * scene `fileId`) from valid uncompiled `<figure data-pharos-motion="...">` blocks so
 * `extractReportReferences` and `publish_document` auto-link motion media assets cleanly.
 */
export function extractDeclarativeMotionFileIds(html: string): string[] {
  const blocks = scanDeclarativeFigureBlocks(html, MOTION_ATTR, MOTION_COMPILED_ATTR);
  if (blocks.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id?: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };

  let ordinal = 0;
  for (const block of blocks) {
    ordinal += 1;
    if (block.compiled || block.end === -1) continue;
    const parsed = parseBlock(block, ordinal);
    if (!parsed.ok) continue;
    add(parsed.typed.spec.audioFileId);
    add(parsed.typed.spec.posterFileId);
    for (const sc of parsed.typed.spec.scenes) {
      add(sc.imageFileId);
      add(sc.fileId);
    }
  }
  return out;
}
