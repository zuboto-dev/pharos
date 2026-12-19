/**
 * Shared quote-aware HTML helpers for declarative report blocks
 * (`<figure data-pharos-diagram="...">` and `<figure data-pharos-chart="...">`).
 *
 * Keeps diagram and chart scanning, attribute parsing, entity decoding, style
 * injection, and XML escaping identical in behavior and security hardening.
 */

export interface ScannedFigureBlock {
  /** Index of the opening `<figure` in the input HTML. */
  start: number;
  /** Index right after `</figure>` in the input HTML (or `-1` if unclosed). */
  end: number;
  /** Full opening `<figure ...>` tag text. */
  openTag: string;
  /** Raw attribute value of the declarative marker attribute. */
  rawType: string;
  /** Inner HTML between `<figure ...>` and `</figure>`. */
  innerHtml: string;
  /** True when the block already carries the compiled attribute set to `"1"`. */
  compiled: boolean;
}

export interface ParsedHtmlAttr {
  name: string;
  value: string | null;
  /** Exact span of the attribute's value (excluding surrounding quotes) in `openTag`, or `-1` for boolean attrs. */
  valueStart: number;
  valueEnd: number;
  quoted: boolean;
}

export interface ExtractedFigureParts {
  rawJson: string;
  figcaptionHtml: string | null;
  captionPosition: 'before' | 'after';
  error?: string;
}

const SKIP_RAW_ELEMENTS = new Set(['script', 'style', 'template']);

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Finds the closing `>` of an HTML tag starting at `openStart`, respecting quoted attribute values. */
export function findTagEnd(html: string, openStart: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = openStart + 1; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Quote-aware HTML opening-tag attribute tokenizer.
 * Never matches text inside another attribute's quoted value (e.g. `title='data-pharos-chart="waterfall"'`)
 * or hyphenated prefixes (e.g. `data-class="x"` vs `class="x"`).
 */
export function parseHtmlOpenTagAttrs(openTag: string): ParsedHtmlAttr[] {
  const attrs: ParsedHtmlAttr[] = [];
  // Skip `<tagName`
  let i = 1;
  while (i < openTag.length && !/[\s/>]/.test(openTag[i]!)) i++;

  while (i < openTag.length) {
    while (i < openTag.length && /\s/.test(openTag[i]!)) i++;
    if (i >= openTag.length || openTag[i] === '>' || openTag[i] === '/') break;

    const nameStart = i;
    while (i < openTag.length && !/[\s=/>]/.test(openTag[i]!)) i++;
    const name = openTag.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }

    while (i < openTag.length && /\s/.test(openTag[i]!)) i++;
    if (openTag[i] !== '=') {
      attrs.push({ name, value: null, valueStart: -1, valueEnd: -1, quoted: false });
      continue;
    }

    i++; // consume '='
    while (i < openTag.length && /\s/.test(openTag[i]!)) i++;
    if (i >= openTag.length) {
      attrs.push({ name, value: '', valueStart: i, valueEnd: i, quoted: false });
      break;
    }

    const ch = openTag[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const valueStart = i + 1;
      const closeIdx = openTag.indexOf(quote, valueStart);
      const valueEnd = closeIdx === -1 ? openTag.length : closeIdx;
      attrs.push({
        name,
        value: openTag.slice(valueStart, valueEnd),
        valueStart,
        valueEnd,
        quoted: true,
      });
      i = closeIdx === -1 ? openTag.length : closeIdx + 1;
    } else {
      const valueStart = i;
      while (i < openTag.length && !/[\s>]/.test(openTag[i]!)) i++;
      const valueEnd = i;
      attrs.push({
        name,
        value: openTag.slice(valueStart, valueEnd),
        valueStart,
        valueEnd,
        quoted: false,
      });
    }
  }

  return attrs;
}

/** Extracts an attribute value from an HTML opening tag (quote-aware, exact attribute name). */
export function readHtmlAttr(openTag: string, attrName: string): string | null {
  const lower = attrName.toLowerCase();
  const found = parseHtmlOpenTagAttrs(openTag).find((a) => a.name === lower);
  if (!found || found.value === null) return null;
  return found.value.trim();
}

export function hasHtmlAttr(openTag: string, attrName: string): boolean {
  const lower = attrName.toLowerCase();
  return parseHtmlOpenTagAttrs(openTag).some((a) => a.name === lower);
}

/** Single-pass decoder for safe HTML character entities in raw-JSON mode (outside `<script>`). */
export function decodeRawJsonHtmlEntities(raw: string): string {
  return raw.replace(/&(lt|gt|amp|apos|#39|#x27);/gi, (match, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'apos':
      case '#39':
      case '#x27':
        return "'";
      default:
        return match;
    }
  });
}

const ATTR_PRESENCE_RE_CACHE = new Map<string, RegExp>();

function hasAttrSubstring(html: string, attrName: string): boolean {
  let re = ATTR_PRESENCE_RE_CACHE.get(attrName);
  if (!re) {
    const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(escaped, 'i');
    ATTR_PRESENCE_RE_CACHE.set(attrName, re);
  }
  return re.test(html);
}

/**
 * Length-safe ASCII case-insensitive prefix match at `pos` directly on `input`.
 * Never calls `.toLowerCase()` on the whole string, so Unicode characters whose lowercase
 * expands in code-unit length (such as Turkish `'İ'` U+0130 -> `'i\u0307'`) never shift offsets.
 */
function startsWithAsciiCI(input: string, pos: number, lowerNeedle: string): boolean {
  if (pos + lowerNeedle.length > input.length) return false;
  for (let i = 0; i < lowerNeedle.length; i++) {
    let c = input.charCodeAt(pos + i);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== lowerNeedle.charCodeAt(i)) return false;
  }
  return true;
}

/** Finds the next occurrence of an ASCII tag needle (starting with `<`) directly on `input`. */
function indexOfTagCI(input: string, lowerNeedle: string, fromPos: number): number {
  let pos = fromPos;
  while (pos < input.length) {
    const lt = input.indexOf('<', pos);
    if (lt === -1) return -1;
    if (startsWithAsciiCI(input, lt, lowerNeedle)) return lt;
    pos = lt + 1;
  }
  return -1;
}

/**
 * Single-pass O(n) scanner for `<figure ... <attrName>="...">...</figure>` blocks.
 * Ignores comments and top-level `<script>`, `<style>`, and `<template>` elements, and safely
 * skips `<script ...>...</script>` inside a figure so JSON strings containing `</figure>`
 * never truncate the figure prematurely. Operates directly on `html` without `.toLowerCase()`
 * copies so Unicode length changes (e.g. U+0130 `'İ'`) can never skew indices.
 */
export function scanDeclarativeFigureBlocks(
  html: string,
  attrName: string,
  compiledAttrName: string,
): ScannedFigureBlock[] {
  // Zero-allocation fast path when the declarative attribute is absent from the report.
  if (!hasAttrSubstring(html, attrName)) return [];

  const blocks: ScannedFigureBlock[] = [];
  let pos = 0;

  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    // Skip HTML comments
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment === -1) break;
      pos = endComment + 3;
      continue;
    }

    // Check tag name (ASCII only)
    const tagMatch = /^<([a-z][a-z0-9-]*)(?=[\s/>])/i.exec(html.slice(lt, lt + 24));
    if (!tagMatch) {
      pos = lt + 1;
      continue;
    }
    const tagName = tagMatch[1]!.toLowerCase();
    const tagEnd = findTagEnd(html, lt);
    if (tagEnd === -1) break;

    // Skip top-level raw-text/template blocks so string literals never trigger false matches
    if (SKIP_RAW_ELEMENTS.has(tagName)) {
      const closeTag = `</${tagName}`;
      let closeIdx = indexOfTagCI(html, closeTag, tagEnd + 1);
      while (closeIdx !== -1) {
        const after = html[closeIdx + closeTag.length];
        if (!after || /[\s>]/.test(after)) {
          const closeEnd = findTagEnd(html, closeIdx);
          pos = closeEnd === -1 ? html.length : closeEnd + 1;
          break;
        }
        closeIdx = indexOfTagCI(html, closeTag, closeIdx + closeTag.length);
      }
      if (closeIdx === -1) break;
      continue;
    }

    if (tagName !== 'figure') {
      pos = tagEnd + 1;
      continue;
    }

    const openTag = html.slice(lt, tagEnd + 1);
    const rawType = readHtmlAttr(openTag, attrName);
    if (rawType === null && !hasHtmlAttr(openTag, attrName)) {
      pos = tagEnd + 1;
      continue;
    }

    const compiled = readHtmlAttr(openTag, compiledAttrName) === '1';

    // Find matching </figure>, tracking nested <figure> and skipping inner comments & <script>
    let depth = 1;
    let cursor = tagEnd + 1;
    let closeStart = -1;
    let closeEnd = -1;
    while (cursor < html.length && depth > 0) {
      const nextLt = html.indexOf('<', cursor);
      if (nextLt === -1) break;
      if (html.startsWith('<!--', nextLt)) {
        const ec = html.indexOf('-->', nextLt + 4);
        if (ec === -1) break;
        cursor = ec + 3;
        continue;
      }
      if (startsWithAsciiCI(html, nextLt, '<script')) {
        const nextCh = html[nextLt + 7];
        if (!nextCh || /[\s/>]/.test(nextCh)) {
          const sOpenEnd = findTagEnd(html, nextLt);
          if (sOpenEnd === -1) break;
          const sClose = indexOfTagCI(html, '</script', sOpenEnd + 1);
          if (sClose === -1) break;
          const sCloseEnd = findTagEnd(html, sClose);
          cursor = sCloseEnd === -1 ? html.length : sCloseEnd + 1;
          continue;
        }
      }
      if (startsWithAsciiCI(html, nextLt, '<figure')) {
        const nextCh = html[nextLt + 7];
        if (!nextCh || /[\s/>]/.test(nextCh)) {
          const fEnd = findTagEnd(html, nextLt);
          if (fEnd === -1) break;
          if (!html.slice(nextLt, fEnd + 1).endsWith('/>')) depth += 1;
          cursor = fEnd + 1;
          continue;
        }
      }
      if (startsWithAsciiCI(html, nextLt, '</figure')) {
        const nextCh = html[nextLt + 8];
        if (!nextCh || /[\s>]/.test(nextCh)) {
          const fCloseEnd = findTagEnd(html, nextLt);
          if (fCloseEnd === -1) break;
          depth -= 1;
          if (depth === 0) {
            closeStart = nextLt;
            closeEnd = fCloseEnd + 1;
            break;
          }
          cursor = fCloseEnd + 1;
          continue;
        }
      }
      cursor = nextLt + 1;
    }

    if (closeStart === -1 || closeEnd === -1) {
      blocks.push({
        start: lt,
        end: -1,
        openTag,
        rawType: rawType ?? '',
        innerHtml: html.slice(tagEnd + 1),
        compiled,
      });
      break;
    }

    blocks.push({
      start: lt,
      end: closeEnd,
      openTag,
      rawType: rawType ?? '',
      innerHtml: html.slice(tagEnd + 1, closeStart),
      compiled,
    });
    pos = closeEnd;
  }

  return blocks;
}

/** Linear-time O(n) HTML comment stripper (avoids regex backtracking on repeated unclosed `<!--`). */
function stripHtmlCommentsLinear(input: string): string {
  if (!input.includes('<!--')) return input;
  const parts: string[] = [];
  let pos = 0;
  while (pos < input.length) {
    const start = input.indexOf('<!--', pos);
    if (start === -1) {
      parts.push(input.slice(pos));
      break;
    }
    const end = input.indexOf('-->', start + 4);
    if (end === -1) {
      parts.push(input.slice(pos));
      break;
    }
    parts.push(input.slice(pos, start));
    pos = end + 3;
  }
  return parts.join('');
}

/**
 * Linear-time O(n + k) scan for closed `<tagName ...>...</tagName>` blocks directly on `input`
 * without calling `.toLowerCase()` (preserving exact UTF-16 code-unit indices even with U+0130 `'İ'`).
 * Uses a monotonic two-pointer cursor over sorted `skipRanges` so thousands of scripts + captions
 * remain strictly linear. Stops immediately when no closing tag exists in the remainder.
 */
function findClosedElementsLinear(
  input: string,
  tagName: string,
  skipRanges: ReadonlyArray<{ start: number; end: number }> = [],
  maxMatches = Infinity,
): Array<{ start: number; end: number; openTag: string; content: string }> {
  const openNeedle = `<${tagName.toLowerCase()}`;
  const closeNeedle = `</${tagName.toLowerCase()}`;
  const matches: Array<{ start: number; end: number; openTag: string; content: string }> = [];
  let pos = 0;
  let openSkipIdx = 0;
  let closeSkipIdx = 0;

  while (pos < input.length && matches.length < maxMatches) {
    const openIdx = indexOfTagCI(input, openNeedle, pos);
    if (openIdx === -1) break;

    // Advance monotonic pointer over sorted skipRanges in amortized O(1)
    while (openSkipIdx < skipRanges.length && skipRanges[openSkipIdx]!.end <= openIdx) {
      openSkipIdx += 1;
    }
    if (
      openSkipIdx < skipRanges.length &&
      openIdx >= skipRanges[openSkipIdx]!.start &&
      openIdx < skipRanges[openSkipIdx]!.end
    ) {
      pos = skipRanges[openSkipIdx]!.end;
      continue;
    }

    const afterName = input[openIdx + openNeedle.length];
    if (afterName && !/[\s/>]/.test(afterName)) {
      pos = openIdx + openNeedle.length;
      continue;
    }
    const openEnd = findTagEnd(input, openIdx);
    if (openEnd === -1) break;

    // Locate the first valid closing tag after openEnd, skipping sorted skipRanges in amortized O(1)
    let closeSearch = openEnd + 1;
    let closeIdx = -1;
    let closeEnd = -1;
    if (closeSkipIdx < openSkipIdx) closeSkipIdx = openSkipIdx;
    while (closeSearch < input.length) {
      const candidate = indexOfTagCI(input, closeNeedle, closeSearch);
      if (candidate === -1) break;
      while (closeSkipIdx < skipRanges.length && skipRanges[closeSkipIdx]!.end <= candidate) {
        closeSkipIdx += 1;
      }
      if (
        closeSkipIdx < skipRanges.length &&
        candidate >= skipRanges[closeSkipIdx]!.start &&
        candidate < skipRanges[closeSkipIdx]!.end
      ) {
        closeSearch = skipRanges[closeSkipIdx]!.end;
        continue;
      }
      const afterClose = input[candidate + closeNeedle.length];
      if (!afterClose || /[\s>]/.test(afterClose)) {
        const ce = findTagEnd(input, candidate);
        if (ce !== -1) {
          closeIdx = candidate;
          closeEnd = ce;
        }
        break;
      }
      closeSearch = candidate + closeNeedle.length;
    }

    // No closing tag anywhere in the remaining input: no later opener can close either -> stop in O(n)!
    if (closeIdx === -1 || closeEnd === -1) break;

    matches.push({
      start: openIdx,
      end: closeEnd + 1,
      openTag: input.slice(openIdx, openEnd + 1),
      content: input.slice(openEnd + 1, closeIdx),
    });
    pos = closeEnd + 1;
  }

  return matches;
}

export function extractDeclarativeFigureParts(
  innerHtml: string,
  attrName: string,
  rawType: string,
): ExtractedFigureParts {
  // Strictly O(n) scans for <script> and <figcaption> (immune to ReDoS and Unicode case-expansion shifts)
  const scriptMatches = findClosedElementsLinear(innerHtml, 'script');

  let figcaptionHtml: string | null = null;
  let figcaptionStart = -1;
  let figcaptionEnd = -1;
  const captionMatches = findClosedElementsLinear(innerHtml, 'figcaption', scriptMatches, 1);
  if (captionMatches.length > 0) {
    const cap = captionMatches[0]!;
    figcaptionHtml = innerHtml.slice(cap.start, cap.end);
    figcaptionStart = cap.start;
    figcaptionEnd = cap.end;
  }

  if (scriptMatches.length > 1) {
    return {
      rawJson: '',
      figcaptionHtml,
      captionPosition: 'after',
      error: `Expected a single <script type="application/json"> block inside <figure ${attrName}="${rawType}">, found ${scriptMatches.length}.`,
    };
  }

  if (scriptMatches.length === 1) {
    const s = scriptMatches[0]!;
    const scriptType = (readHtmlAttr(s.openTag, 'type') ?? '').toLowerCase();
    if (scriptType !== 'application/json') {
      return {
        rawJson: '',
        figcaptionHtml,
        captionPosition: 'after',
        error: `Script inside <figure ${attrName}="${rawType}"> must have type="application/json".`,
      };
    }
    const captionPosition =
      figcaptionStart !== -1 && figcaptionStart < s.start ? 'before' : 'after';
    return {
      rawJson: s.content.trim(),
      figcaptionHtml,
      captionPosition,
    };
  }

  // Raw JSON mode (no <script> wrapper)
  let withoutCaption = innerHtml;
  let captionPosition: 'before' | 'after' = 'after';
  if (figcaptionStart !== -1) {
    const before = stripHtmlCommentsLinear(innerHtml.slice(0, figcaptionStart)).trim();
    const after = stripHtmlCommentsLinear(innerHtml.slice(figcaptionEnd)).trim();
    if (!before && after) captionPosition = 'before';
    withoutCaption = `${innerHtml.slice(0, figcaptionStart)}\n${innerHtml.slice(figcaptionEnd)}`;
  }

  const rawJson = decodeRawJsonHtmlEntities(stripHtmlCommentsLinear(withoutCaption).trim());

  return { rawJson, figcaptionHtml, captionPosition };
}

export function stripTagsPlain(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ensures `className` is in the `<figure>`'s `class` attribute and marks it compiled. */
export function buildCompiledFigureOpenTag(
  openTag: string,
  className: string,
  compiledAttrName: string,
): string {
  const attrs = parseHtmlOpenTagAttrs(openTag);
  const classAttr = attrs.find((a) => a.name === 'class');
  let updated = openTag.slice(0, -1); // strip trailing '>'
  if (classAttr && classAttr.value !== null && classAttr.valueStart >= 0) {
    const existing = classAttr.value.trim();
    const tokens = existing ? existing.split(/\s+/) : [];
    if (!tokens.includes(className)) tokens.push(className);
    const replacement = classAttr.quoted ? tokens.join(' ') : `"${tokens.join(' ')}"`;
    updated =
      updated.slice(0, classAttr.valueStart) + replacement + updated.slice(classAttr.valueEnd);
  } else {
    updated = `${updated} class="${className}"`;
  }
  if (!attrs.some((a) => a.name === compiledAttrName)) {
    updated = `${updated} ${compiledAttrName}="1"`;
  }
  return `${updated}>`;
}

/** Injects a `<style>` block once right after `PHAROS_EDITORIAL_BASE` (or `<head>` / `<!doctype>`). */
export function injectDeclarativeStyle(
  html: string,
  styleTagRe: RegExp,
  styleMarkup: string,
): string {
  if (styleTagRe.test(html)) return html;

  const editorialRe = /<style\b[^>]*data-pharos-editorial="1"[^>]*>[\s\S]*?<\/style>/i;
  const edMatch = editorialRe.exec(html);
  if (edMatch) {
    const at = edMatch.index + edMatch[0].length;
    return `${html.slice(0, at)}\n${styleMarkup}${html.slice(at)}`;
  }

  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return `${html.slice(0, at)}\n${styleMarkup}${html.slice(at)}`;
  }

  const doctypeMatch = /^\s*<!doctype\b[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const at = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, at)}\n${styleMarkup}${html.slice(at)}`;
  }

  return `${styleMarkup}\n${html}`;
}
