import {
  hasDeclarativeCharts,
  stripDeclarativeChartPayloads,
} from '../charts/html.js';
import {
  extractExecutableScriptBodies,
  extractReportReferences,
  hasLiveOnclickOpenFile,
  stripCommentsAndInertHtml,
  stripJsCommentsPreservingStrings,
} from '../connections.js';
import { parseHtmlOpenTagAttrs } from '../declarative-html.js';
import {
  hasDeclarativeDiagrams,
  stripDeclarativeDiagramPayloads,
} from '../diagrams/html.js';
import {
  hasDeclarativeMotions,
  stripDeclarativeMotionPayloads,
} from '../motion/html.js';
import {
  decodeHtmlEntities,
  extractReportSectionTitles,
  htmlHasBoardBlock,
} from '../report-meta.js';
import { reportStylesDarkMode } from './editorial-css.js';
import { HTML_RAW_TEXT_TAGS, scanHtmlTags } from './html-scan.js';

export interface VisualReportLintResult {
  warnings: string[];
  metrics: {
    wordsBeforeVisual: number;
    hasSvg: boolean;
    hasTable: boolean;
    hasKpi: boolean;
    hasMedia: boolean;
    hasSourceLinks: boolean;
  };
}

function stripTagsToPlain(fragment: string): string {
  return fragment
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTagsToWords(fragment: string): number {
  const plain = stripTagsToPlain(fragment);
  if (!plain) return 0;
  return plain.split(' ').filter(Boolean).length;
}

function normalizeSaturatedHex(raw: string): string | null {
  let h = raw.replace('#', '').toLowerCase();
  if (h.length === 3) {
    h = `${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
  }
  if (h.length !== 6) return null;
  const r = Number.parseInt(h.slice(0, 2), 16);
  const g = Number.parseInt(h.slice(2, 4), 16);
  const b = Number.parseInt(h.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  // Ignore near-neutral grays, black, white, and warm stone tints.
  if (Math.max(r, g, b) - Math.min(r, g, b) < 28) return null;
  return `#${h}`;
}

const MAX_KPI_SCAN_COUNT = 12;
const MAX_KPI_SCAN_CHARS = 2000;

function extractBalancedClassTexts(html: string, targetClass: string): string[] {
  const results: string[] = [];
  const openRe = /<([a-z][a-z0-9-]*)\b[^>]*\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi;
  let attempts = 0;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(html)) !== null) {
    const tag = match[1]!.toLowerCase();
    const classRaw = (match[2] ?? match[3] ?? '').trim();
    const tokens = classRaw.toLowerCase().split(/\s+/);
    if (!tokens.includes(targetClass)) continue;
    attempts += 1;
    if (attempts > MAX_KPI_SCAN_COUNT * 2) break;
    const contentStart = match.index + match[0].length;
    const windowEnd = Math.min(html.length, contentStart + MAX_KPI_SCAN_CHARS);
    const slice = html.slice(contentStart, windowEnd);
    const tagTokenRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, 'gi');
    let depth = 1;
    let endOffset = -1;
    let inner: RegExpExecArray | null;
    while ((inner = tagTokenRe.exec(slice)) !== null) {
      if (inner[1] === '/') {
        depth -= 1;
        if (depth === 0) {
          endOffset = inner.index;
          break;
        }
      } else if (!inner[0].endsWith('/>')) {
        depth += 1;
      }
    }
    if (endOffset !== -1) {
      results.push(stripTagsToPlain(slice.slice(0, endOffset)));
      openRe.lastIndex = contentStart + endOffset;
      if (results.length >= MAX_KPI_SCAN_COUNT) break;
    }
  }
  return results;
}

/**
 * Single-pass O(n) strip of nested `<details>...</details>` blocks so progressive
 * disclosure appendices (including nested disclosures) do not trigger prose or activity-log warnings.
 *
 * Scans directly on `html` (avoiding `.toLowerCase()` Unicode length shifts and avoiding per-tag
 * `out += ...` loops that trigger O(n²) temporary allocations under V8 TurboFan on Node 22/24).
 */
function stripDetailsBlocks(html: string): string {
  if (!/<details(?=[\s/>]|$)/i.test(html)) return html;

  const parts: string[] = [];
  const tagRe = /<(\/?)details(?=[\s/>]|$)/gi;
  let copyStart = 0;
  let depth = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(html)) !== null) {
    const isClosing = match[1] === '/';
    const afterTagName = match.index + match[0].length;
    if (isClosing) {
      const nextCh = html[afterTagName];
      if (nextCh && !/[\s>]/.test(nextCh)) continue;
      const gt = html.indexOf('>', afterTagName);
      if (gt === -1) break;
      if (depth > 0) {
        depth -= 1;
        if (depth === 0) copyStart = gt + 1;
      }
      tagRe.lastIndex = gt + 1;
    } else {
      const gt = html.indexOf('>', afterTagName);
      if (gt === -1) break;
      if (depth === 0 && match.index > copyStart) {
        parts.push(html.slice(copyStart, match.index));
      }
      depth += 1;
      tagRe.lastIndex = gt + 1;
    }
  }

  if (depth === 0) {
    if (copyStart === 0) return html;
    if (copyStart < html.length) parts.push(html.slice(copyStart));
  }
  return parts.join('');
}

/**
 * Single-pass O(n) maximum word count of any `<p>` paragraph (handles unclosed `<p>`
 * tags by stopping at the next `<p>` or block-level opener without merging paragraphs).
 */
function maxParagraphWords(html: string): number {
  let maxWords = 0;
  const openRe = /<p\b[^>]*>/gi;
  const endRe =
    /<\/p>|<(?:p|div|section|article|aside|header|footer|main|nav|table|svg|ul|ol|dl|figure|details|h[1-6])\b/gi;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(html)) !== null) {
    const start = match.index + match[0].length;
    endRe.lastIndex = start;
    const stop = endRe.exec(html);
    const end = stop ? stop.index : html.length;
    const words = stripTagsToWords(html.slice(start, end));
    if (words > maxWords) maxWords = words;
    if (end > openRe.lastIndex) {
      openRe.lastIndex = end;
    }
  }
  return maxWords;
}

/**
 * Single-pass O(n) iterator over closed `<svg ...>...</svg>` blocks directly on `body`.
 * Terminates immediately once no closing `</svg>` remains so unclosed `<svg>` floods stay O(n).
 */
function forEachClosedSvgBlock(
  body: string,
  visit: (fragment: string) => boolean | void,
): void {
  const openRe = /<svg(?=[\s/>]|$)/gi;
  const closeRe = /<\/svg\s*>/gi;
  let openMatch: RegExpExecArray | null;
  while ((openMatch = openRe.exec(body)) !== null) {
    const openIdx = openMatch.index;
    closeRe.lastIndex = openIdx + 4;
    const closeMatch = closeRe.exec(body);
    if (!closeMatch) break;
    const closeEnd = closeMatch.index + closeMatch[0].length;
    if (visit(body.slice(openIdx, closeEnd)) === true) return;
    openRe.lastIndex = closeEnd;
  }
}

/**
 * Single-pass O(n) scan over closed `<svg>...</svg>` blocks returning the maximum
 * number of distinct saturated hex fills in any single SVG.
 */
function maxSvgSaturatedColorCount(body: string): number {
  let maxColors = 0;
  forEachClosedSvgBlock(body, (fragment) => {
    const satColors = new Set<string>();
    for (const c of fragment.matchAll(/fill\s*(?:=\s*["']|:\s*)(#[0-9a-f]{3,6})\b/gi)) {
      const normalized = normalizeSaturatedHex(c[1]!);
      if (normalized) satColors.add(normalized);
    }
    if (satColors.size > maxColors) maxColors = satColors.size;
  });
  return maxColors;
}

function hasNonZeroBorderRadius(cssBlock: string): boolean {
  for (const m of cssBlock.matchAll(/\bborder-radius\s*:\s*([^;}\n]+)/gi)) {
    const value = (m[1] ?? '').trim();
    if (!value) continue;
    if (
      /(?:^|[\s/])(?:[1-9]\d*(?:\.\d+)?|0?\.\d*[1-9]\d*)(?:px|rem|em|%|ch|vw|vh)?\b/i.test(value) ||
      /\b(?:var|calc)\s*\(/i.test(value)
    ) {
      return true;
    }
  }
  return false;
}

function hasThickLeftStripeBox(cssBlock: string): boolean {
  const hasThickLeftBorder =
    /\bborder-left\s*:\s*(?:[3-9]|\d{2,})px\s+solid\b/i.test(cssBlock) ||
    /\bborder-left-width\s*:\s*(?:[3-9]|\d{2,})px\b/i.test(cssBlock);
  return hasThickLeftBorder && hasNonZeroBorderRadius(cssBlock);
}

/** A letter-spacing value in em (px counted against a 16 px text size); null for normal or unknown. */
function letterSpacingEm(raw: string): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(em|rem|px)?\s*$/i.exec(raw);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? 'px').toLowerCase();
  return unit === 'px' ? n / 16 : n;
}

const SPACED_CAPS_EM = 0.05;

/**
 * True when uppercase text carries letter-spacing above 0.05em: a style rule (or inline style)
 * with both `text-transform:uppercase` and wide letter-spacing, or an SVG/HTML element whose own
 * letter-spacing is wide and whose text is written in capitals.
 */
function hasSpacedCapitals(cssBlocks: readonly string[], body: string): boolean {
  const isCapitals = (text: string) => {
    const letters = text.replace(/[^A-Za-z]/g, '');
    return letters.length >= 3 && letters === letters.toUpperCase();
  };
  // Classes whose rule spaces letters wide without turning them into capitals
  const wideClasses = new Set<string>();
  for (const block of cssBlocks) {
    let wide = false;
    for (const m of block.matchAll(/\bletter-spacing\s*:\s*([^;}\n!]+)/gi)) {
      const em = letterSpacingEm(m[1] ?? '');
      if (em !== null && em > SPACED_CAPS_EM) wide = true;
    }
    if (!wide) continue;
    if (/\btext-transform\s*:\s*uppercase\b/i.test(block)) return true;
    const selector = block.includes('{') ? block.slice(0, block.lastIndexOf('{')) : '';
    for (const c of selector.matchAll(/\.([A-Za-z_][\w-]*)/g)) wideClasses.add(c[1]!.toLowerCase());
  }
  if (wideClasses.size > 0) {
    for (const m of body.matchAll(
      /<[a-z][a-z0-9]*\b[^>]*\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([^<]{3,})</gi,
    )) {
      const tokens = (m[1] ?? m[2] ?? '').toLowerCase().split(/\s+/);
      if (tokens.some((t) => wideClasses.has(t)) && isCapitals(m[3] ?? '')) return true;
    }
  }
  for (const m of body.matchAll(
    /<(text|tspan|span|div|p|small|strong|b|h[1-6]|th|td|dt|li|label)\b([^>]*\bletter-spacing\s*[=:]\s*["']?\s*([-\d.]+(?:em|rem|px)?)[^>]*)>([^<]{3,})</gi,
  )) {
    const em = letterSpacingEm(m[3] ?? '');
    if (em === null || em <= SPACED_CAPS_EM) continue;
    if (isCapitals(m[4] ?? '')) return true;
  }
  return false;
}

/** A border-radius length in px (rem/em at 16 px); percentages and var()/calc() are not counted. */
function radiusPx(token: string): number | null {
  const m = /^(\d*\.?\d+)(px|rem|em)?$/i.exec(token.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'px').toLowerCase();
  return unit === 'px' ? n : n * 16;
}

const MAX_BOX_RADIUS_PX = 4;

/** True when a style rule, inline style or SVG rectangle rounds its corners by more than 4 px. */
function hasRoundedBoxes(cssBlocks: readonly string[], body: string): boolean {
  for (const block of cssBlocks) {
    for (const m of block.matchAll(/\bborder(?:-[a-z]+)*-radius\s*:\s*([^;}\n!]+)/gi)) {
      for (const token of (m[1] ?? '').split(/[\s/]+/)) {
        const px = radiusPx(token);
        if (px !== null && px > MAX_BOX_RADIUS_PX) return true;
      }
    }
  }
  for (const m of body.matchAll(/<rect\b([^>]*)>/gi)) {
    for (const r of (m[1] ?? '').matchAll(/\br[xy]\s*=\s*["']?\s*(\d*\.?\d+)/gi)) {
      if (Number(r[1]) > MAX_BOX_RADIUS_PX) return true;
    }
  }
  return false;
}

/** Hue (0-360), saturation and lightness (0-1) of a colour written as hex, rgb() or hsl(). */
function parseColourHsl(raw: string): { h: number; s: number; l: number } | null {
  const v = raw.trim().toLowerCase();
  let r: number;
  let g: number;
  let b: number;
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    let h = hex[1]!;
    if (h.length === 3 || h.length === 4) {
      h = h
        .slice(0, 3)
        .split('')
        .map((c) => c + c)
        .join('');
    } else if (h.length === 6 || h.length === 8) {
      h = h.slice(0, 6);
    } else {
      return null;
    }
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else {
    const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v);
    if (rgb) {
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    } else {
      const hsl = /^hsla?\(\s*(-?\d*\.?\d+)(?:deg)?[\s,]+(\d*\.?\d+)%[\s,]+(\d*\.?\d+)%/.exec(v);
      if (!hsl) return null;
      return {
        h: ((Number(hsl[1]) % 360) + 360) % 360,
        s: Number(hsl[2]) / 100,
        l: Number(hsl[3]) / 100,
      };
    }
  }
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s, l };
}

/**
 * The colour family of a clearly coloured value, or null for greys, near-whites, near-blacks,
 * and the two status colours that never count as accents: orange (waits on the owner) and red
 * (errors), hues from 340 to 45 degrees.
 */
function accentFamily(raw: string): string | null {
  const c = parseColourHsl(raw);
  if (!c || c.s < 0.35 || c.l < 0.12 || c.l > 0.9) return null;
  const h = c.h;
  if (h >= 340 || h < 45) return null;
  if (h < 75) return 'yellow';
  if (h < 160) return 'green';
  if (h < 195) return 'cyan';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

/** True for white and near-white colours (lightness 92% or more); see-through washes are not. */
function isNearWhite(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (v === 'white') return true;
  const c = parseColourHsl(v);
  if (!c) return false;
  const rgbaAlpha = /^rgba\([^)]*[,/]\s*(\d*\.?\d+)\s*\)$/.exec(v);
  if (rgbaAlpha && Number(rgbaAlpha[1]) < 0.5) return false;
  const hexAlpha = /^#[0-9a-f]{6}([0-9a-f]{2})$/.exec(v);
  if (hexAlpha && parseInt(hexAlpha[1]!, 16) / 255 < 0.5) return false;
  return c.l >= 0.92;
}

const DIAGRAM_SELECTOR_RE = /\b(?:svg|rect|circle|ellipse|polygon|path|figure)\b|diagram|chart|\.fig\b/i;
const LIGHT_PAINT_DECL_RE = /(?:^|;)\s*(?:background(?:-color)?|fill)\s*:\s*([^;!]+)/gi;

/**
 * True when a diagram paints a fixed white or near-white surface that dark mode never changes:
 * a light `fill` or background written on a drawing's shapes, or a style rule for drawings
 * (svg, figure, .diagram, .chart, .fig) with a light background and no dark-mode rule for it.
 * Custom properties (`--dg-bg:#fff`) are not paint and are skipped.
 */
function hasFixedLightDiagram(body: string, stylesText: string): boolean {
  const { rest, dark: darkMedia } = splitDarkMediaBlocks(stylesText);
  const darkRules: string[] = [darkMedia];
  const lightRules: Array<{ selector: string; decls: string }> = [];
  for (const m of rest.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (m[1] ?? '').trim();
    if (/\.dark\b|\[data-theme\s*=\s*["']?dark/i.test(selector)) {
      darkRules.push(`${selector}{${m[2] ?? ''}}`);
    } else {
      lightRules.push({ selector, decls: m[2] ?? '' });
    }
  }
  const darkText = darkRules.join('\n');
  const darkPaintsDiagrams =
    /(?:background|fill)\s*:/i.test(darkText) && DIAGRAM_SELECTOR_RE.test(darkText);

  let foundLightSvg = false;
  forEachClosedSvgBlock(body, (svg) => {
    for (const tag of svg.matchAll(/<(?:svg|rect|circle|ellipse|polygon|path|g)\b[^>]*>/gi)) {
      const t = tag[0];
      const attr = /\sfill\s*=\s*["']([^"']+)["']/i.exec(t);
      // A fill attribute gives way to any style rule, so a dark rule for drawings can repaint it
      if (attr && isNearWhite(attr[1]!) && !darkPaintsDiagrams) {
        foundLightSvg = true;
        return true;
      }
      const style = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(t);
      if (style) {
        for (const d of (style[1] ?? style[2] ?? '').matchAll(LIGHT_PAINT_DECL_RE)) {
          if (isNearWhite(d[1]!)) {
            foundLightSvg = true;
            return true;
          }
        }
      }
    }
    return false;
  });
  if (foundLightSvg) return true;

  for (const { selector, decls } of lightRules) {
    if (selector.startsWith('@') || !DIAGRAM_SELECTOR_RE.test(selector)) continue;
    const lastParts = selector.split(',').map((x) => x.trim().split(/\s+/).pop() ?? '');
    // A light mat behind a screenshot (`figure img{background:#fff}`) is a picture, not a drawing
    if (lastParts.every((part) => /^img\b/i.test(part))) continue;
    for (const d of decls.matchAll(LIGHT_PAINT_DECL_RE)) {
      if (!isNearWhite(d[1]!)) continue;
      if (!lastParts.some((part) => part && darkText.includes(part))) return true;
    }
  }
  return false;
}

const COLOUR_VALUE_RE = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi;

/** Removes `@media (prefers-color-scheme: dark) { ... }` blocks and returns them separately. */
function splitDarkMediaBlocks(css: string): { rest: string; dark: string } {
  let rest = '';
  let dark = '';
  let pos = 0;
  const re = /@media[^{]*prefers-color-scheme\s*:\s*dark[^{]*\{/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    rest += css.slice(pos, m.index);
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    dark += css.slice(m.index + m[0].length, i - 1);
    pos = i;
    re.lastIndex = i;
  }
  rest += css.slice(pos);
  return { rest, dark };
}

/**
 * Counts accent colour families, separately for the light and the dark look (a report needs a
 * light and a dark shade of the same accent), and returns the larger count. Orange and red are
 * status colours and greys are not accents, so neither is counted.
 */
function countAccentColours(
  stylesText: string,
  inlineStyles: readonly string[],
  body: string,
): number {
  const { rest, dark: darkMedia } = splitDarkMediaBlocks(stylesText);
  const light = new Set<string>();
  const dark = new Set<string>();
  const add = (set: Set<string>, text: string) => {
    for (const m of text.matchAll(COLOUR_VALUE_RE)) {
      const family = accentFamily(m[0]);
      if (family) set.add(family);
    }
  };
  for (const rule of rest.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = rule[1] ?? '';
    const isDark = /\.dark\b|data-theme\s*=\s*["']?dark/i.test(selector);
    add(isDark ? dark : light, rule[2] ?? '');
  }
  add(dark, darkMedia);
  const shared = new Set<string>();
  for (const style of inlineStyles) add(shared, style);
  for (const m of body.matchAll(
    /\b(?:fill|stroke|stop-color|color|flood-color)\s*=\s*["']\s*([^"']+)["']/gi,
  )) {
    add(shared, m[1] ?? '');
  }
  for (const family of shared) {
    light.add(family);
    dark.add(family);
  }
  return Math.max(light.size, dark.size);
}

/**
 * Non-blocking quality and anti-slop check for published HTML/SVG reports:
 * checks visual-first layout, concise lead-in before first visual/KPI, clear takeaway,
 * clickable source links when sourceFileIds are attached, Pharos integration correctness
 * (`html.dark`, readable `data-section`, concise `data-explain`), and common AI-slop tells
 * (card soup, thick left-stripe boxes, eyebrow chrome, pill walls, rainbow charts,
 * step-circle templates, redundant KPI counts in headlines, and prose walls).
 */
export function lintVisualReportHtml(
  html: string,
  meta?: { takeaway?: string; sourceFileIds?: readonly string[] },
): VisualReportLintResult {
  const withoutInjected = html
    .replace(/<script\b[^>]*data-pharos-(?:bridge|media-runtime)="1"[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(
      /<style\b[^>]*data-pharos-(?:editorial|frame|diagram-style|chart-style|motion-style)="1"[^>]*>[\s\S]*?<\/style>/gi,
      '',
    );

  const stylesText = [...withoutInjected.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => m[1] ?? '')
    .join('\n');

  const bodyMatch = withoutInjected.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const rawBody = (bodyMatch ? bodyMatch[1]! : withoutInjected)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const hasDeclarativeDiagram = hasDeclarativeDiagrams(rawBody);
  const hasDeclarativeChart = hasDeclarativeCharts(rawBody);
  const hasDeclarativeMotion = hasDeclarativeMotions(rawBody);
  const body = stripDeclarativeMotionPayloads(
    stripDeclarativeChartPayloads(stripDeclarativeDiagramPayloads(rawBody)),
  );

  const hasSvg = /<svg\b/i.test(body) || hasDeclarativeDiagram || hasDeclarativeChart;
  const hasTable = /<table\b/i.test(body);
  const hasKpi = /class\s*=\s*["'][^"']*\b(?:kpi|kpis|meter|bar|metric|signal)\b/i.test(body);
  const hasMedia =
    /<(?:video|audio)\b/i.test(body) ||
    /\bdata-pharos-impulse\b/i.test(body) ||
    hasDeclarativeMotion;
  const hasVisual =
    hasSvg || hasTable || hasKpi || hasMedia || /<(?:figure|canvas)\b/i.test(body);
  // Reuse extractReportReferences as the single source of truth so linter and auto-linker never disagree
  // on quoted/unquoted data-file-id buttons, script media URLs, posters, comments, or nested templates.
  const extractedRefs = extractReportReferences(withoutInjected);
  const hasOpenFileInScript = extractExecutableScriptBodies(withoutInjected).some((code) =>
    /\bpharos\.openFile\s*\(/i.test(stripJsCommentsPreservingStrings(code)),
  );
  const hasOpenFileInAttr = hasLiveOnclickOpenFile(body);
  const hasSourceLinks = extractedRefs.fileIds.length > 0 || hasOpenFileInScript || hasOpenFileInAttr;

  const firstVisualIdx = body.search(
    /<(?:svg|table|figure|canvas|video|audio)\b|\bdata-pharos-impulse\b|class\s*=\s*["'][^"']*\b(?:kpi|kpis|meter|bar|metric|signal)\b/i,
  );
  const beforeVisual = firstVisualIdx === -1 ? body : body.slice(0, firstVisualIdx);
  const wordsBeforeVisual = stripTagsToWords(beforeVisual);

  const warnings: string[] = [];
  if (!hasVisual) {
    warnings.push(
      'No visual element detected (add an inline <svg> diagram/chart, KPI signal strip, or structured <table>).',
    );
  } else if (wordsBeforeVisual > 90) {
    warnings.push(
      `Lead with the takeaway and KPI/visual strip earlier (${wordsBeforeVisual} words appear before the first visual; target <= 90).`,
    );
  }

  if (meta?.takeaway !== undefined) {
    const t = meta.takeaway.trim();
    if (t.length < 10) {
      warnings.push('Takeaway is very short; summarize the key conclusion in one crisp sentence.');
    } else if (t.length > 240) {
      warnings.push('Takeaway exceeds 240 characters; keep it scannable in 5 seconds.');
    }
  }

  if (meta?.sourceFileIds && meta.sourceFileIds.length > 0 && !hasSourceLinks) {
    warnings.push(
      'Source files are attached, but the report body has no clickable data-file-id / pharos.openFile() citation buttons.',
    );
  }

  // ── Pharos integration & anti-slop checks ────────────────────────────────
  // All new notes use plain language (no HTML/CSS syntax or code terms) so they read
  // cleanly if shown verbatim to the owner in Pharos's Report Check list.

  // 1. Broken dark mode ([data-theme="dark"] without html.dark)
  if (
    /\[\s*data-theme\s*=\s*["']?dark["']?\s*\]/i.test(stylesText) &&
    !/html\.dark\b/i.test(stylesText)
  ) {
    warnings.push(
      'Dark mode uses the wrong theme switch; use the Pharos dark class on the page root so dark mode works.',
    );
  }

  // 2. Bare-number data-section values (breaks sidebar outline)
  let hasBareNumberSection = false;
  for (const m of body.matchAll(/\bdata-section\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? '').trim();
    if (/^\d+\.?$/.test(val)) {
      hasBareNumberSection = true;
      break;
    }
  }
  if (hasBareNumberSection) {
    warnings.push(
      'Section outline labels use bare numbers instead of titles; give each section a short conclusion title.',
    );
  }

  // 3. Long explanation stuffed into data-explain instead of data-tip
  let hasLongDataExplain = false;
  for (const m of body.matchAll(/\bdata-explain\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? '').trim();
    if (val.length > 60) {
      hasLongDataExplain = true;
      break;
    }
  }
  if (hasLongDataExplain) {
    warnings.push(
      'Full explanation sentences were placed in a term name instead of its popover note; keep term names short (under 60 characters).',
    );
  }

  // Single-pass exact class-token counts across body
  let cardCount = 0;
  let pillCount = 0;
  let stepCircleCount = 0;
  let hasLegend = false;
  let hasEyebrow = false;

  const h1CloseIdx = body.search(/<\/h1>/i);
  const firstSectionIdx = body.search(/<(?:section|h2)\b/i);
  const headerRegionEnd =
    h1CloseIdx !== -1
      ? h1CloseIdx
      : firstSectionIdx !== -1
        ? firstSectionIdx
        : Math.min(body.length, 600);

  for (const m of body.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    if (!raw) continue;
    for (const token of raw.toLowerCase().split(/\s+/)) {
      if (token === 'card') cardCount += 1;
      else if (token === 'pill') pillCount += 1;
      else if (token === 'legend') hasLegend = true;
      else if (token === 'step-num' || token === 'step-badge' || token === 'step-circle') {
        stepCircleCount += 1;
      } else if ((token === 'eyebrow' || token === 'kicker') && (m.index ?? 0) < headerRegionEnd) {
        hasEyebrow = true;
      }
    }
  }

  // 4. Card soup (>= 5 boxed .card containers)
  if (cardCount >= 5) {
    warnings.push(
      `Too many boxed cards (${cardCount} found); replace repeated card boxes with thin divider lines, open tables, and margin notes.`,
    );
  }

  // 5. Colored left-stripe callout box (border-left: 3px+ solid combined with border-radius)
  let hasLeftStripeCallout = stylesText.split('}').some((block) => hasThickLeftStripeBox(block));
  if (!hasLeftStripeCallout) {
    for (const m of body.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      if (hasThickLeftStripeBox(m[1] ?? m[2] ?? '')) {
        hasLeftStripeCallout = true;
        break;
      }
    }
  }
  if (hasLeftStripeCallout) {
    warnings.push(
      'Thick left-stripe callout box found; replace bordered accent boxes with a quiet margin note or thin divider line.',
    );
  }

  // 6. Eyebrow / kicker above headline
  if (hasEyebrow) {
    warnings.push(
      'An eyebrow label above the headline repeats the top bar; open directly with the one-sentence conclusion and key numbers.',
    );
  }

  // 7. Pill wall (>= 5 .pill badges)
  if (pillCount >= 5) {
    warnings.push(
      `Too many rounded status pills (${pillCount} found); replace pill walls with quiet status dots and plain text.`,
    );
  }

  // 8. Rainbow chart palette (5+ --bar-N/--series-N/--chart-N vars, 5+ saturated colors paired with a legend, or 6+ saturated colors in one chart)
  const seriesVars = new Set<string>();
  for (const m of `${stylesText}\n${body}`.matchAll(/--(?:bar|series|chart)-\d+/gi)) {
    seriesVars.add(m[0].toLowerCase());
  }
  const maxSvgSaturatedColors = maxSvgSaturatedColorCount(body);
  if (
    seriesVars.size >= 5 ||
    (maxSvgSaturatedColors >= 5 && hasLegend) ||
    maxSvgSaturatedColors >= 6
  ) {
    warnings.push(
      'Too many chart colors used; limit charts to one accent color plus one alert color and label marks directly.',
    );
  }

  // 9. Numbered step-circle card template
  if (stepCircleCount >= 2) {
    warnings.push(
      'Numbered step-circle boxes found; use a clean ruled list or open action table instead.',
    );
  }

  // 10. Headline repeats a count/ratio already in the KPI strip (e.g. "123/123")
  const h1Match = body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) {
    const h1Plain = stripTagsToPlain(h1Match[1]!);
    const h1Ratios = [...h1Plain.matchAll(/\b(\d+)\s*\/\s*(\d+)\b/g)].map((m) => `${m[1]}/${m[2]}`);
    if (h1Ratios.length > 0) {
      const kpiRatios = new Set<string>();
      for (const kpiText of extractBalancedClassTexts(body, 'kpi')) {
        for (const m of kpiText.matchAll(/\b(\d+)\s*\/\s*(\d+)\b/g)) {
          kpiRatios.add(`${m[1]}/${m[2]}`);
        }
      }
      const duplicate = h1Ratios.find((r) => kpiRatios.has(r));
      if (duplicate) {
        warnings.push(
          `The headline repeats ${duplicate} from the number strip; keep the headline focused on the conclusion.`,
        );
      }
    }
  }

  // 11. Long unbroken paragraph (> 180 words in a single <p> outside <details>)
  const bodyWithoutDetails = stripDetailsBlocks(body);
  const maxProseWords = maxParagraphWords(bodyWithoutDetails);
  if (maxProseWords > 180) {
    warnings.push(
      `Long unbroken paragraph found (${maxProseWords} words); break dense prose into a chart, table, or collapsible details section.`,
    );
  }

  // ── Swiss look checks (notes only, like every check above) ────────────────
  const inlineStyles = [...body.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map(
    (m) => m[1] ?? m[2] ?? '',
  );
  const cssBlocks = [...stylesText.split('}'), ...inlineStyles];

  // 12. Spaced capitals (uppercase text with letter-spacing above 0.05em)
  if (hasSpacedCapitals(cssBlocks, body)) {
    warnings.push(
      'Small capitals with wide letter spacing found; write headings and labels in sentence case with normal spacing.',
    );
  }

  // 13. Rounded boxes (corners above 4 px)
  if (hasRoundedBoxes(cssBlocks, body)) {
    warnings.push(
      'Rounded corners above 4 px found; use square corners (0 to 2 px) and thin dividing lines instead of rounded boxes.',
    );
  }

  // 14. More than 2 accent colours (orange for what waits on the owner and red for errors are not counted)
  const accentCount = countAccentColours(stylesText, inlineStyles, body);
  if (accentCount > 2) {
    warnings.push(
      `${accentCount} accent colours found; use one accent colour, orange only for what waits on the owner, and red only for errors.`,
    );
  }

  // 15. A diagram with a fixed light background in a report that follows dark mode
  if (
    (hasSvg || /<figure\b/i.test(body)) &&
    reportStylesDarkMode(withoutInjected) &&
    hasFixedLightDiagram(body, stylesText)
  ) {
    warnings.push(
      'A diagram has a fixed white background, so it stays bright in dark mode; colour diagram boxes, lines and words with the kit colours or the text colour.',
    );
  }

  // 16. Internal Pharos IDs leaking into visible report text or takeaway instead of human-readable titles
  const visibleReportText = `${meta?.takeaway ?? ''}\n${stripTagsToPlain(body)}`.replace(
    /https?:\/\/[^\s<>]+|\/(?:projects|reports|api)\/[^\s<>]+/gi,
    ' ',
  );
  const rawPharosIds = [
    ...new Set(
      [
        ...visibleReportText.matchAll(
          /\b(?:prj|stg|itm|doc|file|dec|req|cmt)_[A-Za-z0-9_-]{2,}\b(?!\.[A-Za-z0-9]{2,5}\b)/g,
        ),
      ].map((m) => m[0]!),
    ),
  ];
  if (rawPharosIds.length > 0) {
    const preview = rawPharosIds.slice(0, 3).join(', ');
    warnings.push(
      `Internal Pharos IDs appear in visible text (${preview}); use human-readable project, task, report, file, and decision titles instead (keep IDs only inside data-file-id or data-item-id attributes).`,
    );
  }

  // 17. Activity-log / work-diary framing instead of a reader-first executive brief
  const EXPLICIT_ACTIVITY_HEADLINE_RE =
    /^(?:summary of (?:work|changes|tasks|what (?:i|we) did)|work (?:completed|done|summary|log)|what (?:i|we) (?:did|built|changed|fixed|shipped|accomplished)|session (?:summary|recap|log|notes)|tasks? (?:completed|finished|done))\b/i;
  const STANDALONE_LOG_HEADLINE_RE =
    /^(?:progress log|activity (?:log|summary|report)|changelog|daily log)(?:\s*$|(?:\s*[:\u2014\u2013\-(]|\s+(?:for|of)\b|\s+\d))/i;
  const ACTIVITY_LOG_SECTION_RE =
    /^(?:\d+[.)\s-]*)?(?:what (?:i|we) (?:did|changed|built|fixed|updated|shipped)|work (?:completed|done|performed)|changes? made|files? (?:changed|modified|edited|updated|created|touched)|actions? taken|commands? run|tests? run|verification log|summary of (?:work|changes)|session (?:notes|recap)|completed tasks?)\b/i;
  const FIRST_PERSON_LOG_LINE_RE =
    /^(?:i|we)\s+(?:updated|edited|modified|created|added|removed|fixed|refactored|ran|executed|checked|inspected|verified|committed|pushed|merged|deployed|implemented|wired|wrote|changed|replaced|cleaned|touched|installed)\b/i;

  const isActivityHeadline = (txt: string): boolean =>
    EXPLICIT_ACTIVITY_HEADLINE_RE.test(txt) || STANDALONE_LOG_HEADLINE_RE.test(txt);

  const h1TextForLog = h1Match ? stripTagsToPlain(h1Match[1]!) : '';
  const takeawayTextForLog = (meta?.takeaway ?? '').trim();
  const hasActivityHeadline =
    isActivityHeadline(h1TextForLog) || isActivityHeadline(takeawayTextForLog);

  // Exclude HTML comments, inert <template>/<pre>/<code>, and nested <details> appendices cleanly
  const activityBody = stripDetailsBlocks(stripCommentsAndInertHtml(body));

  // Count logical sections once: data-section takes precedence over <h2> (matching Pharos outline semantics)
  const dataSectionValues: string[] = [];
  for (const m of activityBody.matchAll(/\bdata-section\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? '').trim();
    if (val) dataSectionValues.push(val);
  }
  const logicalSectionTitles: string[] = [];
  if (dataSectionValues.length > 0) {
    logicalSectionTitles.push(...dataSectionValues);
  } else {
    const h2OpenRe = /<h2\b[^>]*>/gi;
    const h2EndRe = /<\/h2>|<(?:h[1-6]|section|div|p|ul|ol|table|main|body)\b/gi;
    let hm: RegExpExecArray | null;
    while ((hm = h2OpenRe.exec(activityBody)) !== null) {
      const start = hm.index + hm[0].length;
      h2EndRe.lastIndex = start;
      const stop = h2EndRe.exec(activityBody);
      const end = stop ? stop.index : activityBody.length;
      const val = stripTagsToPlain(activityBody.slice(start, end))
        .replace(/^\d+\s+/, '')
        .trim();
      if (val) logicalSectionTitles.push(val);
      if (end > h2OpenRe.lastIndex) h2OpenRe.lastIndex = end;
    }
  }
  let activitySectionCount = 0;
  for (const label of logicalSectionTitles) {
    if (ACTIVITY_LOG_SECTION_RE.test(label)) activitySectionCount += 1;
  }

  // Linear O(n) forward-only scanner over <p> and <li> blocks (supports omitted </p> / </li>)
  let firstPersonLogLines = 0;
  if (!hasActivityHeadline && activitySectionCount < 2) {
    const blockOpenRe = /<(p|li)\b[^>]*>/gi;
    const blockEndRe =
      /<\/(?:p|li|ul|ol|div|section|article|main|body|details|aside|blockquote|td|th)>|<(?:p|li|ul|ol|div|section|article|aside|header|footer|main|nav|table|svg|dl|figure|details|h[1-6])\b/gi;
    let bm: RegExpExecArray | null;
    while ((bm = blockOpenRe.exec(activityBody)) !== null) {
      const start = bm.index + bm[0].length;
      blockEndRe.lastIndex = start;
      const stop = blockEndRe.exec(activityBody);
      const end = stop ? stop.index : activityBody.length;
      const plain = stripTagsToPlain(activityBody.slice(start, end));
      if (plain.length >= 16 && FIRST_PERSON_LOG_LINE_RE.test(plain)) {
        firstPersonLogLines += 1;
        if (firstPersonLogLines >= 4) break;
      }
      if (end > blockOpenRe.lastIndex) blockOpenRe.lastIndex = end;
    }
  }

  if (hasActivityHeadline || activitySectionCount >= 2 || firstPersonLogLines >= 4) {
    warnings.push(
      'Report reads like an activity log of actions taken rather than a reader-first executive brief; lead with conclusions, decisions, and business or product impact, and move implementation checklists to task outcomes or a collapsed details section.',
    );
  }

  return {
    warnings,
    metrics: { wordsBeforeVisual, hasSvg, hasTable, hasKpi, hasMedia, hasSourceLinks },
  };
}

/**
 * Turns plain-English report quality warnings into concrete, first-pass remediation hints
 * for MCP agents so reports clear with 0 warnings on the first retry (or first publish).
 */
export function buildReportLintHints(
  warnings: readonly string[],
  meta?: { sourceFileIds?: readonly string[] },
): string[] {
  const hints: string[] = [];
  for (const w of warnings) {
    const low = w.toLowerCase();
    if (low.startsWith('near-duplicate topic ')) {
      hints.push('Use the exact topic from project_snapshot if this report belongs to that topic.');
    } else if (low.includes('no visual element')) {
      hints.push(
        'Add a .kpis strip (<div class="kpis"><div class="kpi">...</div></div>), a declarative <figure data-pharos-diagram="flow"> / <figure data-pharos-chart="..."> block, an Impulse narrated video, a <figure class="video-brief"> video embed, or a structured <table>.',
      );
    } else if (low.includes('words appear before the first visual')) {
      hints.push(
        'Move the .kpis strip or opening visual directly under <h1> and the 1-sentence <p class="lead"> so <= 90 words precede the first visual.',
      );
    } else if (low.includes('internal pharos ids')) {
      hints.push('Replace raw Pharos IDs in visible prose and takeaway with human-readable titles; keep IDs strictly inside data-file-id/data-item-id attributes.');
    } else if (low.includes('source files are attached') && low.includes('data-file-id')) {
      const ids = (meta?.sourceFileIds ?? []).slice(0, 4);
      const example =
        ids.length > 0
          ? ` (e.g. ${ids.map((id) => `<button type="button" data-file-id="${id}">...</button>`).join(', ')})`
          : '';
      hints.push(`Add clickable source buttons in the HTML for attached sourceFileIds${example}.`);
    } else if (low.includes('wrong theme switch')) {
      hints.push('Replace [data-theme="dark"] selectors with html.dark (or drop custom theme CSS and rely on .pharos-editorial tokens).');
    } else if (low.includes('bare numbers instead of titles')) {
      hints.push('Give every <section class="sec" data-section="..."> a short readable conclusion title instead of a bare number.');
    } else if (low.includes('placed in a term name')) {
      hints.push('Keep data-explain under 60 characters (term name only) and put the plain-English explanation in data-tip="...".');
    } else if (low.includes('boxed cards')) {
      hints.push('Replace repeated .card containers with .pharos-editorial open tables, .compare two-column layouts, or thin ruled lists.');
    } else if (low.includes('left-stripe callout')) {
      hints.push('Replace thick colored border-left boxes with <div class="callout"> or <aside class="side"> from the Swiss Base Kit.');
    } else if (low.includes('eyebrow label')) {
      hints.push('Remove the .eyebrow / .kicker element above <h1>; Pharos already shows project and topic breadcrumbs in the top bar.');
    } else if (low.includes('rounded status pills')) {
      hints.push('Replace .pill walls with quiet <span class="st"><span class="dot"></span>Label</span> marks or plain table text.');
    } else if (low.includes('too many chart colors') || low.includes('accent colours found')) {
      hints.push('Use Pharos kit tokens (--accent blue, --warn orange only for owner-waiting, --danger red for errors, neutral --ink/--mute/--line).');
    } else if (low.includes('step-circle')) {
      hints.push('Replace numbered step-circle cards with <ol class="steps"> from the Swiss Base Kit.');
    } else if (low.includes('headline repeats')) {
      hints.push('Remove the KPI ratio (e.g. N/M) from <h1> so the headline states the conclusion while .kpis carries the numbers.');
    } else if (low.includes('long unbroken paragraph')) {
      hints.push('Split paragraphs over 180 words into a table, bullet list, visual diagram, or <details> block.');
    } else if (low.includes('small capitals')) {
      hints.push('Remove uppercase + wide letter-spacing (> 0.05em) styles; use sentence case with default kit typography.');
    } else if (low.includes('rounded corners above 4 px')) {
      hints.push('Keep border-radius at 0–2px (or drop custom border-radius and rely on .pharos-editorial).');
    } else if (low.includes('fixed white background')) {
      hints.push('Replace fixed #fff/white/#f5f5f5 fills in SVGs/diagrams with none, var(--tint), var(--ink), or var(--rule-strong).');
    } else if (low.includes('activity log')) {
      hints.push(
        'Rewrite around reader-first conclusions (see skills/pharos-reporter/references/WRITING-CRAFT.md): state the takeaway in <h1> and data-section titles, replace "What I did" / "Files changed" sections with impact, risks, and trade-offs, and keep file/commit lists in task outcomes or inside <details>.',
      );
    } else if (low.startsWith('takeaway ')) {
      hints.push('Write takeaway as one plain-English conclusion sentence between 10 and 240 characters.');
    }
  }
  return hints;
}

export const LONG_REPORT_VIDEO_WORD_THRESHOLD = 700;
export const LONG_REPORT_VIDEO_SECTION_THRESHOLD = 4;
export const LONG_REPORT_VIDEO_MIN_WORDS_WITH_SECTIONS = 450;

export interface ReportVideoSuggestion {
  recommended: true;
  skill: 'impulse-pharos-video';
  wordCount: number;
  sectionCount: number;
  reason: string;
  guidance: string;
}

/** Strips raw-text elements (`<script>`, `<style>`, `<noscript>`, etc.) in a single linear O(n) pass. */
function stripRawTextElementsLinear(html: string): string {
  const tags = scanHtmlTags(html);
  const parts: string[] = [];
  let cursor = 0;
  for (const t of tags) {
    if (!t.isClosing && HTML_RAW_TEXT_TAGS.has(t.name)) {
      if (t.start > cursor) parts.push(html.slice(cursor, t.start));
      cursor = t.bodyEnd;
    }
  }
  if (cursor === 0) return html;
  if (cursor < html.length) parts.push(html.slice(cursor));
  return parts.join('');
}

/** Extracts inner `<body>` slice linearly when present, avoiding `<head>` text and regex backtracking. */
function extractBodySliceLinear(html: string): string {
  const tags = scanHtmlTags(html);
  let bodyOpenEnd = -1;
  let bodyCloseStart = -1;
  for (const t of tags) {
    if (!t.isClosing && t.name === 'body' && bodyOpenEnd === -1) {
      bodyOpenEnd = t.end;
    } else if (t.isClosing && t.name === 'body' && bodyOpenEnd !== -1) {
      bodyCloseStart = t.start;
    }
  }
  if (bodyOpenEnd === -1) return html;
  return bodyCloseStart !== -1 && bodyCloseStart >= bodyOpenEnd
    ? html.slice(bodyOpenEnd, bodyCloseStart)
    : html.slice(bodyOpenEnd);
}

/**
 * Linear O(n) strip of collapsed `<details>` blocks while keeping visible `<details open>`
 * content (handling arbitrary nesting and unclosed collapsed `<details>` to EOF).
 */
function stripCollapsedDetailsOnly(html: string): string {
  if (!/<details(?=[\s/>]|$)/i.test(html)) return html;
  const tags = scanHtmlTags(html);
  const parts: string[] = [];
  let cursor = 0;
  const stack: boolean[] = [];
  let collapsedCount = 0;

  for (const t of tags) {
    if (t.name !== 'details') continue;
    if (!t.isClosing) {
      const isOpen = parseHtmlOpenTagAttrs(t.raw).some((a) => a.name === 'open');
      const isCollapsed = !isOpen;
      if (collapsedCount === 0 && isCollapsed && t.start > cursor) {
        parts.push(html.slice(cursor, t.start));
      }
      stack.push(isCollapsed);
      if (isCollapsed) collapsedCount += 1;
    } else if (stack.length > 0) {
      const wasCollapsed = stack.pop()!;
      if (wasCollapsed) {
        collapsedCount -= 1;
        if (collapsedCount === 0) {
          cursor = t.end;
        }
      }
    }
  }
  if (collapsedCount === 0) {
    if (cursor === 0 && parts.length === 0) return html;
    if (cursor < html.length) parts.push(html.slice(cursor));
  }
  return parts.join('');
}

let cachedWordSegmenter: Intl.Segmenter | null | undefined;
function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedWordSegmenter !== undefined) return cachedWordSegmenter;
  try {
    cachedWordSegmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'word' })
        : null;
  } catch {
    cachedWordSegmenter = null;
  }
  return cachedWordSegmenter;
}

/**
 * Unicode-aware word counter for HTML fragments: inserts breaks at tags, decodes HTML entities
 * without splitting contractions, ignores standalone punctuation, and uses `Intl.Segmenter`
 * so multilingual/CJK reports count accurately (with a documented Unicode-script fallback).
 */
function countVisibleHtmlWords(html: string): number {
  const tags = scanHtmlTags(html);
  const parts: string[] = [];
  let cursor = 0;
  for (const t of tags) {
    if (t.start > cursor) parts.push(html.slice(cursor, t.start));
    parts.push(' ');
    cursor = t.bodyEnd;
  }
  if (cursor < html.length) parts.push(html.slice(cursor));
  const plain = decodeHtmlEntities(parts.join(''));
  const segmenter = getWordSegmenter();
  if (segmenter) {
    let count = 0;
    for (const seg of segmenter.segment(plain)) {
      if (seg.isWordLike) count += 1;
    }
    return count;
  }
  const cjk = plain.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  const nonCjk = plain.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' ');
  const latin = nonCjk.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return latin + Math.ceil(cjk / 2);
}

/**
 * Evaluates whether a narrative Pharos report is long enough to benefit from an embedded
 * 45–90s narrated Impulse explainer video (via the `impulse-pharos-video` skill).
 *
 * Returns a structured non-blocking suggestion when visible narrative reaches >= 700 words
 * (or >= 4 substantive sections with >= 450 words) and no visible video, Impulse embed, or
 * Motion Brief is present yet. Excludes checklists, project map boards (modern and legacy),
 * collapsed `<details>` appendices (while counting `<details open>`), inert code/template
 * blocks, and declarative JSON payloads in linear O(n) time.
 */
export function evaluateReportVideoSuggestion(
  html: string,
  meta?: { kind?: string; stagedHtmlUploadSupported?: boolean },
): ReportVideoSuggestion | null {
  if (meta?.kind === 'board') return null;

  const liveHtml = stripCommentsAndInertHtml(html);
  if (htmlHasBoardBlock(liveHtml)) return null;

  const withoutRaw = stripRawTextElementsLinear(liveHtml);
  const rawBody = extractBodySliceLinear(withoutRaw);
  const body = stripDeclarativeMotionPayloads(
    stripDeclarativeChartPayloads(stripDeclarativeDiagramPayloads(rawBody)),
  );
  const visibleBody = stripCollapsedDetailsOnly(body);

  // Inspect actual opening-tag attributes on visible markup (never prose or tooltip strings)
  const visibleTags = scanHtmlTags(visibleBody);
  const wrapPrefixes = new Set<string>();
  const stagePrefixes = new Set<string>();
  let hasVideoOrMotion = false;
  let hasInteractiveDataFields = false;

  for (const t of visibleTags) {
    if (t.isClosing) continue;
    if (t.name === 'video') {
      hasVideoOrMotion = true;
      break;
    }
    const attrs = parseHtmlOpenTagAttrs(t.raw);
    for (const attr of attrs) {
      const val = (attr.value ?? '').trim();
      if (attr.name === 'data-field' && val) {
        hasInteractiveDataFields = true;
      }
      if (attr.name === 'data-pharos-impulse') {
        hasVideoOrMotion = true;
        break;
      }
      if (attr.name === 'data-pharos-player' && val.toLowerCase() === 'impulse') {
        hasVideoOrMotion = true;
        break;
      }
      if (attr.name === 'id' && val) {
        const lowerId = val.toLowerCase();
        if (lowerId.endsWith('_wrap') && lowerId.length > 5) {
          const prefix = lowerId.slice(0, -5);
          if (stagePrefixes.has(prefix)) {
            hasVideoOrMotion = true;
            break;
          }
          wrapPrefixes.add(prefix);
        } else if (lowerId.endsWith('_stage') && lowerId.length > 6) {
          const prefix = lowerId.slice(0, -6);
          if (wrapPrefixes.has(prefix)) {
            hasVideoOrMotion = true;
            break;
          }
          stagePrefixes.add(prefix);
        }
      }
    }
    if (hasVideoOrMotion) break;
  }
  if (hasVideoOrMotion) return null;

  const wordCount = countVisibleHtmlWords(visibleBody);
  // Keep compact interactive fill-in checklists (< 700 words with data-field controls) calm,
  // while still prompting Impulse walkthroughs on long narrative/gate checklists.
  if (
    meta?.kind === 'checklist' &&
    hasInteractiveDataFields &&
    wordCount < LONG_REPORT_VIDEO_WORD_THRESHOLD
  ) {
    return null;
  }
  const sectionCount = extractReportSectionTitles(visibleBody).length;

  const meetsWordThreshold = wordCount >= LONG_REPORT_VIDEO_WORD_THRESHOLD;
  const meetsSectionThreshold =
    sectionCount >= LONG_REPORT_VIDEO_SECTION_THRESHOLD &&
    wordCount >= LONG_REPORT_VIDEO_MIN_WORDS_WITH_SECTIONS;
  if (!meetsWordThreshold && !meetsSectionThreshold) return null;

  const scopeLabel =
    sectionCount > 0 ? `${wordCount} words across ${sectionCount} sections` : `${wordCount} words`;

  const guidance = meta?.stagedHtmlUploadSupported
    ? 'If the impulse-pharos-video skill is installed or `pharos impulse status` resolves a local installation (source != "npx"), generate a concise narrated Impulse walkthrough grounded in this report\'s verified findings, register narration.mp3 and a 16:9 poster via attach_file and HTTP PUT their bytes directly to each returned uploadUrl (signed on authenticated hosts), merge the player locally into your report file with `pharos impulse embed --dir <out> --into report.template.html --out report.html --audio-file-id <audioId> --poster-file-id <posterId>` (prints compact { outPath, byteLength, sha256 } without dumping the 250 KB bundle into chat), then publish the assembled file via staged HTML upload: call publish_document with { projectId, id, prepareHtmlUpload: { byteLength, sha256 } }, HTTP PUT report.html to the returned htmlUploadUrl, and finalize with publish_document using htmlUploadId instead of inline html. Never substitute a declarative <figure data-pharos-motion> slideshow (slideshows are disabled and rejected on publish); if no local Impulse installation is available, attach a rendered <video> clip or keep static diagrams and charts.'
    : 'If the impulse-pharos-video skill is installed or `pharos impulse status` resolves a local installation (source != "npx"), generate a concise narrated Impulse walkthrough grounded in this report\'s verified findings, attach narration.mp3 and a 16:9 poster via attach_file, merge the player locally with `pharos impulse embed --dir <out> --into report.template.html --out report.html --audio-file-id <audioId> --poster-file-id <posterId>`, and re-call publish_document with the same id. Never substitute a declarative <figure data-pharos-motion> slideshow (slideshows are disabled and rejected on publish); if no local Impulse installation is available, attach a rendered <video> clip or keep static diagrams and charts.';

  return {
    recommended: true,
    skill: 'impulse-pharos-video',
    wordCount,
    sectionCount,
    reason: `This report is long enough (${scopeLabel}) that a 45–90s narrated walkthrough video will help the owner grasp the conclusions immediately.`,
    guidance,
  };
}
