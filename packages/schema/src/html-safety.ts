import {
  compileReportCharts,
  hasDeclarativeCharts,
  stripDeclarativeChartPayloads,
} from './charts/html.js';
import {
  extractExecutableScriptBodies,
  extractReportReferences,
  hasLiveOnclickOpenFile,
  stripCommentsAndInertHtml,
  stripJsCommentsAndStrings,
  stripJsCommentsPreservingStrings,
} from './connections.js';
import {
  compileReportDiagrams,
  hasDeclarativeDiagrams,
  stripDeclarativeDiagramPayloads,
} from './diagrams/html.js';
import { parseHtmlOpenTagAttrs } from './declarative-html.js';
import {
  compileReportMotions,
  DISALLOWED_MOTION_SLIDESHOW_ERROR,
  hasDeclarativeMotions,
  hasLiveMotionSlideshowMarkup,
  stripDeclarativeMotionPayloads,
} from './motion/html.js';
import {
  decodeHtmlEntities,
  extractReportSectionTitles,
  htmlHasBoardBlock,
} from './report-meta.js';

export const MAX_REPORT_HTML_BYTES = 1_500_000;

const REPORT_CSP_BASE =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src data:;";

export const REPORT_CSP_META = `${REPORT_CSP_BASE} form-action 'none';`;

export const REPORT_CSP_HEADER = `${REPORT_CSP_BASE} sandbox allow-scripts; form-action 'none'; frame-ancestors 'self' http://localhost:* http://127.0.0.1:*;`;

const SAFE_FRAME_ORIGIN_RE = /^https?:\/\/(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/;

function validateStrictOrigin(raw: string, label: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const match = SAFE_FRAME_ORIGIN_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid ${label} origin "${raw}": expected explicit http(s)://host[:port] origin without wildcards or paths.`,
    );
  }
  if (match[1]) {
    const port = Number(match[1]);
    if (port < 1 || port > 65535) {
      throw new Error(`Invalid port in ${label} origin "${raw}".`);
    }
  }
  return trimmed;
}

function buildReportCspBase(mediaOrigin?: string): string {
  if (!mediaOrigin) return REPORT_CSP_BASE;
  const origin = validateStrictOrigin(mediaOrigin, 'report media');
  return `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' ${origin} data: blob:; media-src 'self' ${origin} data: blob:; font-src data:;`;
}

/**
 * Builds the `<meta http-equiv="Content-Security-Policy">` directive string for reports.
 * When `mediaOrigin` is supplied (the exact validated Pharos server origin), allows
 * opaque-origin sandboxed iframes (`sandbox="allow-scripts"`) to load same-server media,
 * posters, images, and WebVTT tracks without relaxing `sandbox` or opening `connect-src`.
 */
export function buildReportCspMeta(mediaOrigin?: string): string {
  return `${buildReportCspBase(mediaOrigin)} form-action 'none';`;
}

/**
 * Builds the strict sandbox Content-Security-Policy header for `/reports/:docId`,
 * isolating even direct top-level report navigations onto an opaque sandboxed origin
 * (`sandbox allow-scripts; form-action 'none';`) and optionally allowing additional
 * explicit `http(s)://host[:port]` embedding origins and the exact Pharos server
 * `mediaOrigin` for `img-src` and `media-src`.
 */
export function buildReportCspHeader(
  extraFrameAncestors?: readonly string[],
  mediaOrigin?: string,
): string {
  const base = buildReportCspBase(mediaOrigin);
  if (!extraFrameAncestors || extraFrameAncestors.length === 0) {
    return `${base} sandbox allow-scripts; form-action 'none'; frame-ancestors 'self' http://localhost:* http://127.0.0.1:*;`;
  }
  const validated: string[] = [];
  const seen = new Set<string>();
  for (const raw of extraFrameAncestors) {
    if (!raw.trim()) continue;
    const trimmed = validateStrictOrigin(raw, 'report frame-ancestors');
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      validated.push(trimmed);
    }
  }
  if (validated.length === 0) {
    return `${base} sandbox allow-scripts; form-action 'none'; frame-ancestors 'self' http://localhost:* http://127.0.0.1:*;`;
  }
  return `${base} sandbox allow-scripts; form-action 'none'; frame-ancestors 'self' http://localhost:* http://127.0.0.1:* ${validated.join(' ')};`;
}

export type HtmlValidationResult = { ok: true } | { ok: false; errors: string[] };

const HTML_STRUCTURAL_TAG_RE =
  /<(?:!doctype\s+html|html|head|body|main|section|article|div|svg|table|header|figure)\b/i;

const FORBIDDEN_PATTERNS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /<iframe\b/i, reason: 'Nested <iframe> elements are forbidden in visual reports.' },
  { re: /<object\b/i, reason: '<object> elements are forbidden in visual reports.' },
  { re: /<embed\b/i, reason: '<embed> elements are forbidden in visual reports.' },
  { re: /<base\b/i, reason: '<base> tags are forbidden in visual reports.' },
  {
    re: /<meta[^>]+http-equiv\s*=\s*["']?refresh/i,
    reason: 'Meta refresh redirects are forbidden in visual reports.',
  },
  {
    re: /<script[^>]+src\s*=/i,
    reason: 'External <script src="..."> loads are forbidden; reports must be self-contained.',
  },
  {
    re: /<link[^>]+href\s*=\s*["']?\s*(?:https?:|\/\/)/i,
    reason: 'External <link href="..."> stylesheets/fonts are forbidden; inline CSS instead.',
  },
  {
    re: /@import\s+(?:url\s*\()?\s*["']?\s*(?:https?:|\/\/)/i,
    reason: 'External CSS @import rules are forbidden; inline all styles.',
  },
  {
    re: /\b(?:fetch\s*\(|XMLHttpRequest\b|navigator\.sendBeacon\b|new\s+WebSocket\b|new\s+EventSource\b)/,
    reason: 'Network calls are forbidden in self-contained reports.',
  },
  {
    re: /\b(?:document\.cookie|window\.top|parent\.document|window\.parent\.location)\b/,
    reason: 'Parent/cookie access is forbidden in sandboxed reports.',
  },
];

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

const FORBIDDEN_SCRIPT_NAV_ALWAYS_RE =
  /(?:\b(?:window|self|globalThis|document)\s*\.\s*location\b|(?<![.\w$])location\s*\.\s*(?:href|assign|replace|reload)\b|\b(?:window|self|globalThis)\s*\.\s*open\s*\()/i;
const FORBIDDEN_BARE_LOCATION_ASSIGN_RE = /(?<![.\w$])location\s*=(?!=)/i;
const LOCAL_LOCATION_DECL_RE = /\b(?:const|let|var)\s+location\b/;

function hasForbiddenScriptNavigation(scriptBody: string): boolean {
  const codeOnly = stripJsCommentsAndStrings(scriptBody);
  if (FORBIDDEN_SCRIPT_NAV_ALWAYS_RE.test(codeOnly)) return true;
  if (FORBIDDEN_BARE_LOCATION_ASSIGN_RE.test(codeOnly) && !LOCAL_LOCATION_DECL_RE.test(codeOnly)) {
    return true;
  }
  return false;
}

export function validateVisualReportHtml(html: string): HtmlValidationResult {
  const errors: string[] = [];
  const trimmed = html.trim();

  if (!trimmed) {
    return { ok: false, errors: ['Report HTML cannot be empty.'] };
  }

  const byteLen = utf8ByteLength(trimmed);
  if (byteLen > MAX_REPORT_HTML_BYTES) {
    errors.push(
      `Report HTML exceeds ${Math.round(MAX_REPORT_HTML_BYTES / 1024)} KB limit (${Math.round(byteLen / 1024)} KB).`,
    );
  }

  if (!HTML_STRUCTURAL_TAG_RE.test(trimmed)) {
    errors.push(
      'Report must be a bespoke HTML/CSS/SVG document (contains no structural HTML elements — do not publish raw Markdown).',
    );
  } else if (
    /^(?:#{1,6}\s|---\s*\n)/m.test(trimmed) &&
    !/<(?:!doctype|html|style|svg)\b/i.test(trimmed)
  ) {
    errors.push(
      'Input looks like Markdown rather than a self-contained HTML/CSS/SVG visual report.',
    );
  }

  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(trimmed)) {
      errors.push(rule.reason);
    }
  }

  const authorScripts = extractExecutableScriptBodies(
    trimmed
      .replace(/<script\b[^>]*data-pharos-bridge="1"[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<script\b[^>]*data-pharos-media-runtime="1"[^>]*>[\s\S]*?<\/script>/gi, ''),
  );
  if (authorScripts.some((body) => hasForbiddenScriptNavigation(body))) {
    errors.push(
      'Scripted frame navigation and popup calls (location redirects, window.open) are forbidden in sandboxed reports.',
    );
  }

  if (hasLiveMotionSlideshowMarkup(trimmed)) {
    errors.push(DISALLOWED_MOTION_SLIDESHOW_ERROR);
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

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
 */
function stripDetailsBlocks(html: string): string {
  const lower = html.toLowerCase();
  let out = '';
  let pos = 0;
  let depth = 0;
  while (pos < html.length) {
    const nextTag = lower.indexOf('<', pos);
    if (nextTag === -1) {
      if (depth === 0) out += html.slice(pos);
      break;
    }
    if (depth === 0 && nextTag > pos) {
      out += html.slice(pos, nextTag);
    }
    if (lower.startsWith('<details', nextTag)) {
      const ch = lower[nextTag + 8];
      if (!ch || /[\s/>]/.test(ch)) {
        const gt = lower.indexOf('>', nextTag + 8);
        if (gt === -1) {
          if (depth === 0) out += html.slice(nextTag);
          break;
        }
        depth += 1;
        pos = gt + 1;
        continue;
      }
    } else if (lower.startsWith('</details', nextTag)) {
      const ch = lower[nextTag + 9];
      if (!ch || /[\s>]/.test(ch)) {
        const gt = lower.indexOf('>', nextTag + 9);
        if (gt === -1) {
          if (depth === 0) out += html.slice(nextTag);
          break;
        }
        if (depth > 0) depth -= 1;
        else out += html.slice(nextTag, gt + 1);
        pos = gt + 1;
        continue;
      }
    }
    if (depth === 0) out += '<';
    pos = nextTag + 1;
  }
  return out;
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
 * Single-pass O(n) scan over closed `<svg>...</svg>` blocks returning the maximum
 * number of distinct saturated hex fills in any single SVG.
 */
function maxSvgSaturatedColorCount(body: string): number {
  const lower = body.toLowerCase();
  let maxColors = 0;
  let pos = 0;
  while (pos < body.length) {
    const openIdx = lower.indexOf('<svg', pos);
    if (openIdx === -1) break;
    const nextCh = lower[openIdx + 4];
    if (nextCh && !/[\s/>]/.test(nextCh)) {
      pos = openIdx + 4;
      continue;
    }
    const closeIdx = lower.indexOf('</svg>', openIdx + 4);
    if (closeIdx === -1) break;
    const fragment = body.slice(openIdx, closeIdx + 6);
    const satColors = new Set<string>();
    for (const c of fragment.matchAll(/fill\s*(?:=\s*["']|:\s*)(#[0-9a-f]{3,6})\b/gi)) {
      const normalized = normalizeSaturatedHex(c[1]!);
      if (normalized) satColors.add(normalized);
    }
    if (satColors.size > maxColors) maxColors = satColors.size;
    pos = closeIdx + 6;
  }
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

  for (const svg of body.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)) {
    for (const tag of svg[0].matchAll(/<(?:svg|rect|circle|ellipse|polygon|path|g)\b[^>]*>/gi)) {
      const t = tag[0];
      const attr = /\sfill\s*=\s*["']([^"']+)["']/i.exec(t);
      // A fill attribute gives way to any style rule, so a dark rule for drawings can repaint it
      if (attr && isNearWhite(attr[1]!) && !darkPaintsDiagrams) return true;
      const style = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(t);
      if (style) {
        for (const d of (style[1] ?? style[2] ?? '').matchAll(LIGHT_PAINT_DECL_RE)) {
          if (isNearWhite(d[1]!)) return true;
        }
      }
    }
  }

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
    if (low.includes('no visual element')) {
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
  let out = '';
  let cursor = 0;
  for (const t of tags) {
    if (!t.isClosing && HTML_RAW_TEXT_TAGS.has(t.name)) {
      if (t.start > cursor) out += html.slice(cursor, t.start);
      cursor = t.bodyEnd;
    }
  }
  if (cursor < html.length) out += html.slice(cursor);
  return out;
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
  const tags = scanHtmlTags(html);
  let out = '';
  let cursor = 0;
  const stack: boolean[] = [];
  let collapsedCount = 0;

  for (const t of tags) {
    if (t.name !== 'details') continue;
    if (!t.isClosing) {
      const isOpen = parseHtmlOpenTagAttrs(t.raw).some((a) => a.name === 'open');
      const isCollapsed = !isOpen;
      if (collapsedCount === 0 && isCollapsed && t.start > cursor) {
        out += html.slice(cursor, t.start);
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
  if (collapsedCount === 0 && cursor < html.length) {
    out += html.slice(cursor);
  }
  return out;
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

/**
 * Pick mode inside a report ('pharos:pick-*' messages). Its own block inside the bridge script:
 * the page sends 'pharos:pick-start' / 'pharos:pick-end' (only from the parent window, like
 * 'pharos:outline-field'); while on, the pointer is a crosshair and the thing under it gets an
 * outline and a small label with its heading path. The thing is what the pointer is on when it
 * carries words or is drawn (a heading, a paragraph, a list item, a table cell, column or row, a
 * chart, a stat, a button or tab, a picture, code, a quote, a callout, a term, a file chip, a line
 * of text, a card); words inside a sentence count as the sentence, and a bare wrapper falls back to
 * the callout, card or section around it; a row of labelled buttons is a filter bar, a row of file
 * chips a file list, checkbox rows a checklist. ↑ (or Alt + wheel up, or 'pharos:pick-wider' from
 * the page) widens the outline to the box around it, ↓ ('pharos:pick-narrower') steps back; the
 * label's tooltip says so. A click posts 'pharos:picked' with the heading path, the kind, its words
 * as lines (each block on its own line, "Label: a · b" for a group of buttons, "- item" for list
 * items, "[x] " / "[ ] " for checklist rows, hidden words and icon glyphs left out, about 600
 * characters cut where a line ends), one detail (the chart point, the cell, the term's meaning, the
 * file id, the lists a filter bar controls) and its anchor. Escape posts 'pharos:pick-cancel'.
 * Clicks, hovers, arrow keys and Alt + wheel while picking never reach the report or the rest of the
 * bridge (tabs, term pop-ups, file openers, links).
 */
const PHAROS_PICK_BLOCK = `
  // ---- Pick mode ('pharos:pick-*') ----
  (function pickMode(){
    var picking = false;
    var box = null;
    var tag = null;
    var cursorStyle = null;
    // The block under the pointer, and the steps out from it that the arrow keys walked
    var current = null;
    var lastPoint = null;
    var ladder = [];
    var BLOCK_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'];
    // The report's own hover effects (pop-ups, tooltips drawn by its script) stay quiet while picking
    var HOVER_EVENTS = ['pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave'];
    var HEADINGS = 'h1,h2,h3,h4,h5,h6';
    function flat(s, max){
      var t = String(s || '').replace(/\\s+/g, ' ').trim();
      return t.length > max ? t.slice(0, max) : t;
    }
    function isOwn(el){
      return el === box || el === tag || (box && box.contains && box.contains(el)) || (tag && tag.contains && tag.contains(el));
    }
    var STRUCTURE = 'section,article,[data-section],main';
    var PHRASING = /^(a|span|b|strong|em|i|u|s|small|mark|sup|sub|code|kbd|abbr|cite|q|time|dfn|var|samp|label|data|del|ins|font|bdi|bdo)$/;
    var STAT_CLASS = /(^|\\s)[\\w-]*(kpi|stat|metric)(-?(card|tile|box|item|cell))?(\\s|$)/i;
    var STAT_STRIP = /(^|\\s)[\\w-]*(kpis|stats|metrics|kpi-row|kpi-strip|kpi-grid|stat-strip|stat-row|stat-grid|stats-row|stats-grid)(\\s|$)/i;
    var CALLOUT_CLASS = /(^|\\s)[\\w-]*(callout|sidenote|side-note|admonition|aside|alert|notice|warning|note)(\\s|$)/i;
    var NUMBERISH = /^[^A-Za-z0-9]{0,3}\\d[\\d.,:%\\/\\s\\u00d7x+\\u2013\\u2192-]*[A-Za-z%\\u00d7+]{0,6}$/;
    function cls(el){ return String((el && el.getAttribute && el.getAttribute('class')) || ''); }
    function tagOf(el){ return String(el.tagName || '').toLowerCase(); }
    function ownText(el){
      var kids = el.childNodes || [];
      for (var i = 0; i < kids.length; i++) if (kids[i].nodeType === 3 && flat(kids[i].textContent, 1)) return true;
      return false;
    }
    function displayOf(el){
      try { return String(window.getComputedStyle(el).display || ''); } catch (e) { return ''; }
    }
    // Words inside a sentence (a link, bold words, a footnote mark) belong to the line around them
    function isInline(el){
      if (!PHRASING.test(tagOf(el))) return false;
      var d = displayOf(el);
      return !d || d === 'inline' || d === 'contents';
    }
    // A box the reader sees as one thing: a border, a fill or a shadow of its own
    function isBox(el){
      try {
        var cs = window.getComputedStyle(el);
        var bg = String(cs.backgroundColor || '');
        var filled = bg && bg !== 'transparent' && !/rgba\\([^)]*,\\s*0\\)$/.test(bg);
        var bordered = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && parseFloat(cs.borderBottomWidth) > 0;
        var shadow = cs.boxShadow && cs.boxShadow !== 'none';
        return !!(filled || bordered || shadow);
      } catch (e) { return false; }
    }
    function isCallout(el){
      if (!el || !el.matches) return false;
      if (el.matches('aside,[role=note],[role=alert],[role=status]')) return true;
      return CALLOUT_CLASS.test(cls(el)) && !isInline(el);
    }
    function isStructure(el){ return !!(el && el.matches && el.matches(STRUCTURE)); }
    // A number with its label: .kpi > .v + .l, a cell of a .kpis strip, or a small card of two to four
    // short lines where one is a number
    function looksLikeStat(n){
      var kids = n.children || [];
      if (kids.length < 2 || kids.length > 4 || ownText(n)) return false;
      var total = flat(n.textContent, 400);
      if (!total || total.length > 200) return false;
      var number = false;
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].children && kids[i].children.length > 1) return false;
        var t = flat(kids[i].textContent, 60);
        if (t && t.length <= 16 && NUMBERISH.test(t)) number = true;
      }
      return number && !!n.parentElement && n.parentElement.children.length >= 2;
    }
    function statAround(el){
      var n = el;
      for (var depth = 0; n && depth < 4; depth++, n = n.parentElement) {
        if (n === document.body || isStructure(n) || n.matches('table,ul,ol,li,p,figure,svg,h1,h2,h3,h4,h5,h6')) return null;
        if (STAT_CLASS.test(cls(n))) return n;
        if (n.parentElement && STAT_STRIP.test(cls(n.parentElement))) return n;
        if (looksLikeStat(n)) return n;
        // A big number set apart from the words that follow it: <div><b>0</b> reports use …</div>
        var own = flat(n.textContent, 60);
        var up = n.parentElement;
        if (n !== el || !up || n.children.length || own.length > 16 || !NUMBERISH.test(own)) continue;
        if (up !== document.body && !isStructure(up) && ownText(up) && flat(up.textContent, 400).length <= 200 && displayOf(n) !== 'inline') return up;
      }
      return null;
    }
    function topSvg(el){
      var svg = el.closest('svg');
      if (!svg) return null;
      while (svg.parentElement && svg.parentElement.closest && svg.parentElement.closest('svg')) svg = svg.parentElement.closest('svg');
      return svg;
    }
    // A small drawing with no words of its own (an icon, a dot) is part of what is around it
    function isIcon(svg){
      if (svg.closest('a,button,[role=button],summary,label')) return true;
      var r = svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
      return !!(r && r.width > 0 && r.height > 0 && r.width <= 32 && r.height <= 32 && !svg.querySelector('text'));
    }
    // The drawings in a figure, not counting the small ones inside them
    function chartsIn(fig){
      var all = fig.querySelectorAll('svg,canvas');
      var n = 0;
      for (var i = 0; i < all.length; i++) if (!(all[i].parentElement && all[i].parentElement.closest('svg'))) n++;
      return n;
    }
    // ---- Readable excerpts: one line per block, "Label: a · b" groups, [x] / [ ] checklist rows ----
    var SKIP_TAGS = /^(script|style|template|noscript|svg|canvas|use|title|iframe|object|meta|link|head)$/;
    var LETTER = /[0-9A-Za-zª-ʯͰ-῿Ⰰ-ⷿ぀-퟿]/;
    // Icon-font letters, emoji and lone drawn glyphs (a dot, a box, a tick) say nothing in words
    var ICON_CHARS = /[-️‍]|[\\ud800-\\udbff][\\udc00-\\udfff]/g;
    var ICON_TOKEN = /(^|\\s)[•⌀-⏿■-➿⬀-⯿]+(?=\\s|$)/g;
    var EXCERPT_MAX = 600;
    var VALUE_SEL = 'button,a[href],option,[role=button],[role=tab],[role=option],[role=radio],[role=switch],[role=menuitemradio],[data-file-id]';
    var CHIP_CLASS = /(^|\\s)[\\w-]*(chip|pill|tag|badge|token|toggle)(\\s|$)/i;
    function isHidden(el){
      if (!el || el.nodeType !== 1) return false;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      if (/(^|;)\\s*(display\\s*:\\s*none|visibility\\s*:\\s*hidden)/i.test(String(el.getAttribute('style') || ''))) return true;
      try {
        var cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return true;
      } catch (e) {}
      return false;
    }
    function dropGlyphs(s){
      return String(s || '').replace(ICON_CHARS, '').replace(ICON_TOKEN, '$1').replace(/\\s+/g, ' ').trim();
    }
    // The words a reader sees: hidden parts, drawings and icon glyphs left out; a box boundary is a space
    function textOf(el, skipSel){
      var parts = [];
      (function grab(n){
        if (n.nodeType === 3) { parts.push(n.nodeValue || ''); return; }
        if (n.nodeType !== 1 || isOwn(n) || isHidden(n)) return;
        var t = tagOf(n);
        if (SKIP_TAGS.test(t)) return;
        if (n !== el && skipSel && n.matches && n.matches(skipSel)) return;
        if (t === 'br') { parts.push(' '); return; }
        if (t === 'input' || t === 'textarea') {
          var ty = String(n.getAttribute('type') || '').toLowerCase();
          if (ty === 'checkbox' || ty === 'radio' || ty === 'hidden') return;
          var v = flat(n.value, 160);
          if (v) parts.push(' ' + v + ' ');
          return;
        }
        if (t === 'select') {
          var opt = n.options && n.selectedIndex >= 0 ? n.options[n.selectedIndex] : null;
          if (opt) parts.push(' ' + flat(opt.textContent, 120) + ' ');
          return;
        }
        var inl = isInline(n);
        parts.push(inl ? '\\u0001' : ' ');
        var kids = n.childNodes || [];
        for (var i = 0; i < kids.length; i++) grab(kids[i]);
        parts.push(inl ? '\\u0001' : ' ');
      })(el);
      // A number set against a word in its own span ("01" + "Prepare") gets a space; else the join is tight
      return tidyJoin(parts.join(''));
    }
    function tidyJoin(s){
      return dropGlyphs(String(s).replace(/(\\d)\\u0001+(?=[A-Za-z])|([A-Za-z])\\u0001+(?=\\d)/g, '$1$2 ').replace(/\\u0001/g, ''));
    }
    function labelText(el){
      return textOf(el) || flat(el.getAttribute('aria-label'), 120) || flat(el.getAttribute('title'), 120);
    }
    // A row's parts: what sits in separate boxes (a title and its note) stays apart
    function pieces(el){
      var n = el;
      for (var d = 0; d < 8; d++) {
        var kids = [];
        for (var i = 0; i < n.children.length; i++) {
          var c = n.children[i];
          if (tagOf(c) !== 'input' && textOf(c)) kids.push(c);
        }
        if (ownText(n) || !kids.length) return [textOf(n)];
        if (kids.length === 1) { n = kids[0]; continue; }
        var out = [];
        for (var j = 0; j < kids.length; j++) out.push(textOf(kids[j]));
        return out;
      }
      return [textOf(n)];
    }
    function checkboxOf(el){
      var boxes = el.querySelectorAll('input[type=checkbox],[role=checkbox]');
      return boxes.length === 1 ? boxes[0] : null;
    }
    function isChecked(cb){
      return tagOf(cb) === 'input' ? !!cb.checked : cb.getAttribute('aria-checked') === 'true';
    }
    function isCheckItem(el){
      return !!(el && el.matches && el.matches('li,[role=listitem]') && checkboxOf(el) && !el.querySelector('li,[role=listitem]'));
    }
    function checkItemLine(el){
      var cb = checkboxOf(el);
      var words = pieces(el).filter(function(p){ return !!p; }).join(' — ');
      return (cb && isChecked(cb) ? '[x] ' : '[ ] ') + words;
    }
    function isValue(el){
      if (!el.matches) return false;
      if (el.matches(VALUE_SEL) || CHIP_CLASS.test(cls(el))) return true;
      return tagOf(el) === 'label' && !!el.querySelector('input[type=radio],input[type=checkbox]');
    }
    // A label followed by buttons, options or chips: "View: All · Unchecked"; null when it is not one
    function groupLines(el){
      var kids = el.children || [];
      if (kids.length < 2) return null;
      var lines = [];
      var label = '';
      var vals = [];
      var count = 0;
      var files = 0;
      var links = 0;
      var labelled = false;
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (isHidden(c) || SKIP_TAGS.test(tagOf(c))) continue;
        var t = labelText(c);
        if (isValue(c)) {
          if (t) {
            vals.push(t);
            count++;
            if (c.matches('[data-file-id]')) files++;
            if (c.matches('a[href]')) links++;
          }
          continue;
        }
        if (!t) continue;
        if (t.length > 40 || c.querySelector(VALUE_SEL)) return null;
        if (label && !vals.length) return null;
        if (vals.length) lines.push((label ? label + ': ' : '') + vals.join(' · '));
        label = t;
        labelled = true;
        vals = [];
      }
      if (label && !vals.length) return null;
      if (vals.length) lines.push((label ? label + ': ' : '') + vals.join(' · '));
      if (count < 2) return null;
      return { lines: lines, files: files === count, links: links === count, labelled: labelled };
    }
    // A bar of groups: the element itself, or each of its parts, is a label-and-buttons group
    function controlGroup(el){
      if (!el || el.nodeType !== 1 || el === document.body) return null;
      var g = groupLines(el);
      if (g) return g;
      var kids = el.children || [];
      var all = { lines: [], files: true, links: true, labelled: false };
      var n = 0;
      for (var i = 0; i < kids.length; i++) {
        if (isHidden(kids[i]) || !textOf(kids[i])) continue;
        var sub = groupLines(kids[i]);
        if (!sub) return null;
        n++;
        all.lines = all.lines.concat(sub.lines);
        all.files = all.files && sub.files;
        all.links = all.links && sub.links;
        all.labelled = all.labelled || sub.labelled;
      }
      return n >= 2 ? all : null;
    }
    function isStatEl(el){
      if (!el || !el.matches || el.matches('table,ul,ol,li,p,figure,svg,h1,h2,h3,h4,h5,h6')) return false;
      return STAT_CLASS.test(cls(el)) || (!!el.parentElement && STAT_STRIP.test(cls(el.parentElement))) || looksLikeStat(el);
    }
    function statText(el){
      var parts = [];
      var nodes = el.childNodes || [];
      for (var i = 0; i < nodes.length; i++) {
        var t = nodes[i].nodeType === 3 ? dropGlyphs(nodes[i].nodeValue) : (nodes[i].nodeType === 1 ? textOf(nodes[i]) : '');
        if (t) parts.push(t);
      }
      // Pieces in boxes of their own are set apart; a number followed by its words reads as one line
      return parts.length ? parts.join(ownText(el) ? ' ' : ' · ') : textOf(el);
    }
    function tableLines(table){
      var names = columnNames(table);
      var rows = table.querySelectorAll('tr');
      var out = [];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r.closest('table') !== table || isHidden(r)) continue;
        if (names.length && (r.closest('thead') || isHeaderRow(r))) continue;
        if (names.length) { var p = rowPairs(r, names); if (p) out.push(p); continue; }
        var cells = [];
        for (var j = 0; j < r.children.length; j++) { var v = textOf(r.children[j]); if (v) cells.push(v); }
        if (cells.length) out.push(cells.join(' | '));
      }
      return out;
    }
    var LINE_TAGS = /^(h[1-6]|p|dt|dd|figcaption|caption|blockquote|summary|legend|label)$/;
    // The block as lines: headings, paragraphs and rows each on their own line, lists as "- item"
    function excerptLines(root){
      var out = [];
      var total = 0;
      function add(line){
        var lead = /^ */.exec(String(line))[0];
        var t = dropGlyphs(line);
        if (!t || total > EXCERPT_MAX) return;
        t = lead + t;
        out.push(t);
        total += t.length + 1;
      }
      function addIndented(indent, line){
        var t = dropGlyphs(line);
        if (t) add(indent + t);
      }
      function walk(el, indent, top){
        if (total > EXCERPT_MAX || el.nodeType !== 1 || isOwn(el) || isHidden(el)) return;
        var t = tagOf(el);
        if (SKIP_TAGS.test(t)) {
          if ((t === 'svg' || t === 'canvas') && !isIcon(el)) {
            var cn = flat(el.getAttribute('aria-label'), 160);
            if (cn) addIndented(indent, 'Chart: ' + cn);
          }
          return;
        }
        if (t === 'img') { addIndented(indent, flat(el.getAttribute('alt'), 200)); return; }
        if (t === 'pre') {
          var code = String(el.textContent || '').split('\\n');
          for (var c = 0; c < code.length; c++) if (code[c].trim()) add(indent + code[c].trim());
          return;
        }
        if (t === 'table') { var tl = tableLines(el); for (var r = 0; r < tl.length; r++) addIndented(indent, tl[r]); return; }
        if (isCheckItem(el)) { add(indent + checkItemLine(el)); return; }
        if (t === 'li') {
          addIndented(indent, (top ? '' : '- ') + textOf(el, 'ul,ol'));
          for (var k = 0; k < el.children.length; k++) {
            if (el.children[k].matches('ul,ol')) walk(el.children[k], indent + '  ', false);
          }
          return;
        }
        if (LINE_TAGS.test(t)) { addIndented(indent, textOf(el)); return; }
        if (isStatEl(el)) { addIndented(indent, statText(el)); return; }
        var g = controlGroup(el);
        if (g) { for (var q = 0; q < g.lines.length; q++) addIndented(indent, g.lines[q]); return; }
        if (isInline(el)) { addIndented(indent, textOf(el)); return; }
        // A box: its parts in order; loose words between them make a line of their own
        var buf = [];
        function flush(){
          if (!buf.length) return;
          addIndented(indent, tidyJoin(buf.join('\\u0001')));
          buf = [];
        }
        var kids = el.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
          var ch = kids[i];
          if (ch.nodeType === 3) { buf.push(ch.nodeValue || ''); continue; }
          if (ch.nodeType !== 1) continue;
          if (isInline(ch) && !isCheckItem(ch)) { buf.push(textOf(ch)); continue; }
          flush();
          walk(ch, indent, false);
        }
        flush();
      }
      walk(root, '', true);
      return out;
    }
    // About 600 characters, cut where a line ends
    function trimLines(lines){
      var out = [];
      var total = 0;
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i];
        if (total + l.length > EXCERPT_MAX) {
          if (!out.length) {
            var cut = l.slice(0, EXCERPT_MAX);
            var sp = cut.lastIndexOf(' ');
            out.push((sp > EXCERPT_MAX * 0.6 ? cut.slice(0, sp) : cut).replace(/[\\s,.;:]+$/, '') + '…');
          } else out.push('…');
          return out;
        }
        out.push(l);
        total += l.length + 1;
      }
      return out;
    }
    // A container's kind: what the reader would call it
    function containerKind(el){
      if (isCheckItem(el)) return 'checklist item';
      var t = tagOf(el);
      if (t === 'li') return 'list item';
      if (t === 'table') return 'table';
      if (t === 'tr') return 'table row';
      if (t === 'figure') return el.querySelector('svg,canvas') ? 'chart' : 'figure';
      if (t === 'blockquote') return 'quote';
      var g = controlGroup(el);
      if (g) return g.files ? 'file list' : g.links ? 'list' : 'filter bar';
      if (isFileList(el)) return 'file list';
      var checks = el.querySelectorAll('li input[type=checkbox],li [role=checkbox]').length;
      if (t === 'ul' || t === 'ol') return checks >= 1 ? 'checklist' : 'list';
      if (isStatEl(el)) return 'stat';
      if (isCallout(el)) return 'callout';
      if (isStructure(el)) return checks >= 2 && !ownHeading(el) ? 'checklist' : 'section';
      if (checks >= 2) return 'checklist';
      if (isBox(el)) return 'card';
      return 'block';
    }
    // A section's own heading: an h2 / h3 as its child or in its first box (not the page's h1)
    function ownHeading(el){
      for (var i = 0; i < el.children.length; i++) {
        var c = el.children[i];
        if (/^h[23]$/.test(tagOf(c))) return true;
        for (var j = 0; j < c.children.length; j++) if (/^h[23]$/.test(tagOf(c.children[j]))) return true;
      }
      return false;
    }
    // Rows that each hold a file chip
    function isFileList(el){
      if (el.querySelectorAll('[data-file-id]').length < 2) return false;
      var others = 0;
      for (var i = 0; i < el.children.length; i++) {
        var c = el.children[i];
        if (isHidden(c) || !textOf(c)) continue;
        if (c.matches('[data-file-id]') || c.querySelector('[data-file-id]')) continue;
        if (++others > 1 || textOf(c).length > 40) return false;
      }
      return true;
    }
    // The next wider block: the nearest box around it that shows more than it does
    function widerBlock(block){
      var base = textOf(block.el);
      for (var u = block.el.parentElement; u && u !== document.body && u !== document.documentElement; u = u.parentElement) {
        if (isOwn(u) || isInline(u)) continue;
        if (textOf(u) === base) continue;
        return { el: u, kind: containerKind(u) };
      }
      return null;
    }
    // The list a filter bar works on: aria-controls, else the lists and sections right after it
    function controlledNames(el){
      var names = [];
      function nameOf(n){
        var h = n.matches(HEADINGS) ? n : n.querySelector(HEADINGS);
        return flat(n.getAttribute('aria-label'), 80) || flat(n.getAttribute('data-section'), 80) || (h ? textOf(h).slice(0, 80) : '') || containerKind(n);
      }
      var ids = String(el.getAttribute('aria-controls') || '').split(/\\s+/);
      for (var i = 0; i < ids.length; i++) {
        var target = ids[i] ? document.getElementById(ids[i]) : null;
        if (target && !isOwn(target)) names.push(nameOf(target));
      }
      if (names.length) return names;
      var first = null;
      for (var s = el.nextElementSibling; s && names.length < 6; s = s.nextElementSibling) {
        if (SKIP_TAGS.test(tagOf(s))) continue;
        var listy = s.matches('ul,ol,table,section,article,details,[data-section],[role=list],[role=table],[role=grid]') || s.querySelector('li,tr');
        if (!listy) break;
        if (first && tagOf(s) !== tagOf(first)) break;
        if (!first) first = s;
        names.push(nameOf(s));
      }
      return names;
    }
    function blockAt(target){
      var el = target && target.nodeType === 1 ? target : (target && target.parentElement);
      if (!el || !el.closest || isOwn(el)) return null;
      if (el === document.documentElement || el === document.body) return null;
      var file = el.closest('[data-file-id]');
      if (file) return { el: file, kind: 'file' };
      var term = el.closest('[data-tip],[data-explain]');
      if (term) return { el: term, kind: 'term' };
      var svg = topSvg(el);
      if (svg && !isIcon(svg)) {
        var fig = svg.closest('figure');
        var mark = el === svg ? null : el;
        return { el: fig && chartsIn(fig) === 1 ? fig : svg, kind: 'chart', svg: svg, mark: mark };
      }
      if (svg) el = svg.parentElement || el;
      // A button is its label; a big one that holds a whole card lets its parts be picked
      var btn = el.closest('button,[role=tab],[role=button],summary');
      if (btn && flat(btn.textContent, 200).length <= 120) return { el: btn, kind: 'button' };
      var img = el.closest('img');
      if (img) return { el: img, kind: 'picture' };
      var canvas = el.closest('canvas');
      if (canvas) return { el: canvas.closest('figure') || canvas, kind: 'chart', svg: canvas };
      var pre = el.closest('pre');
      if (pre) return { el: pre, kind: 'code' };
      var cell = el.closest('td,th');
      if (cell) {
        var row = cell.parentElement;
        var head = row && (row.closest('thead') || isHeaderRow(row));
        return { el: cell, kind: head ? 'table column' : 'table cell' };
      }
      var tr = el.closest('tr');
      if (tr) return { el: tr, kind: 'table row' };
      var table = el.closest('table');
      if (table) return { el: table, kind: 'table' };
      var h = el.closest(HEADINGS);
      if (h) return { el: h, kind: 'heading' };
      var cap = el.closest('figcaption,caption');
      if (cap) return { el: cap, kind: 'caption' };
      var li = el.closest('li');
      if (li) return { el: li, kind: isCheckItem(li) ? 'checklist item' : 'list item' };
      var p = el.closest('p,dd,dt');
      if (p) return { el: p, kind: 'paragraph' };
      var q = el.closest('blockquote');
      if (q) return { el: q, kind: 'quote' };
      var stat = statAround(el);
      if (stat) return { el: stat, kind: 'stat' };
      // A drawn shape without words (a dot, a bar) belongs to the nearest thing with words
      var b = el;
      while (b && b !== document.body && !flat(b.textContent, 1)) b = b.parentElement;
      while (b && b !== document.body && b.parentElement && b.parentElement !== document.body && isInline(b)) b = b.parentElement;
      if (!b || b === document.body || b === document.documentElement) return null;
      if (b !== el) {
        var statUp = statAround(b);
        if (statUp) return { el: statUp, kind: 'stat' };
      }
      if (b.matches('figure')) return { el: b, kind: b.querySelector('svg,canvas') ? 'chart' : 'figure', svg: b.querySelector('svg,canvas') };
      if (b.matches('a[href]')) return { el: b, kind: 'link' };
      // The label of a row of buttons or file chips stands for the whole row
      var up = b.parentElement;
      if (up && up !== document.body && !isValue(b) && !isStructure(up) && controlGroup(up)) return { el: up, kind: containerKind(up) };
      if (b.matches('ul,ol') || controlGroup(b) || isFileList(b)) return { el: b, kind: containerKind(b) };
      if (isStructure(b)) return { el: b, kind: containerKind(b) };
      if (isCallout(b)) return { el: b, kind: 'callout' };
      if (ownText(b)) return { el: b, kind: 'text' };
      if (isBox(b)) return { el: b, kind: containerKind(b) };
      // One short line made of a few pieces (a legend entry, a label row)
      if (b.children.length <= 6 && flat(b.textContent, 400).length <= 200) return { el: b, kind: 'text' };
      // A bare wrapper: the callout, card or section around it
      for (var u = b.parentElement; u && u !== document.body; u = u.parentElement) {
        if (isCallout(u)) return { el: u, kind: 'callout' };
        if (isStructure(u) || isBox(u)) return { el: u, kind: containerKind(u) };
      }
      return { el: b, kind: 'block' };
    }
    // A row where every cell is a header cell (a header row outside a thead)
    function isHeaderRow(row){
      var cells = row.children || [];
      if (!cells.length) return false;
      for (var i = 0; i < cells.length; i++) if (tagOf(cells[i]) !== 'th') return false;
      return true;
    }
    function cellIndex(cell){
      var idx = 0;
      var row = cell.parentElement;
      for (var i = 0; row && i < row.children.length; i++) {
        if (row.children[i] === cell) return idx;
        idx += Number(row.children[i].getAttribute('colspan')) || 1;
      }
      return idx;
    }
    // The column names: the last header row in the thead, else the first row when it is all header cells
    function columnNames(table){
      var rows = table.querySelectorAll('tr');
      var headRow = null;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].closest('table') !== table) continue;
        if (rows[i].closest('thead') || isHeaderRow(rows[i])) headRow = rows[i];
        else break;
      }
      var names = [];
      if (!headRow) return names;
      for (var j = 0; j < headRow.children.length; j++) {
        var c = headRow.children[j];
        var span = Number(c.getAttribute('colspan')) || 1;
        for (var s = 0; s < span; s++) names.push(flat(c.textContent, 60));
      }
      return names;
    }
    function rowPairs(row, names){
      var out = [];
      for (var i = 0; i < row.children.length; i++) {
        var c = row.children[i];
        var v = flat(c.textContent, 120);
        if (!v) continue;
        var name = names[cellIndex(c)];
        out.push(name && name !== v ? name + ': ' + v : v);
      }
      return out.join(' \\u00b7 ');
    }
    function columnValues(th){
      var table = th.closest('table');
      var idx = cellIndex(th);
      var vals = [];
      var rows = table ? table.querySelectorAll('tr') : [];
      for (var i = 0; i < rows.length && vals.length < 12; i++) {
        if (rows[i].closest('table') !== table || rows[i].closest('thead') || isHeaderRow(rows[i])) continue;
        for (var j = 0; j < rows[i].children.length; j++) {
          if (cellIndex(rows[i].children[j]) === idx) { var v = flat(rows[i].children[j].textContent, 60); if (v) vals.push(v); break; }
        }
      }
      return vals.join(' \\u00b7 ');
    }
    // A chart mark's own words: its text, its <title> or aria-label; else the words of the small group
    // it sits in (a point and its label) with its data-* values
    function markLabel(mark, svg){
      var words = '';
      var data = [];
      for (var n = mark; n && n !== svg && n.nodeType === 1; n = n.parentElement) {
        var t = tagOf(n);
        if (t === 'text' || t === 'tspan') return flat((t === 'tspan' && n.parentElement ? n.parentElement : n).textContent, 160);
        for (var k = 0; k < n.children.length; k++) {
          if (tagOf(n.children[k]) === 'title') { var tt = flat(n.children[k].textContent, 160); if (tt) return tt; }
        }
        var aria = flat(n.getAttribute('aria-label'), 160);
        if (aria) return aria;
        if (!words && t === 'g') { var gw = flat(n.textContent, 200); if (gw.length <= 120) words = gw; }
        for (var a = 0; a < n.attributes.length && data.length < 4; a++) {
          var at = n.attributes[a];
          if (/^data-/.test(at.name) && !/^data-(pharos|zoom|no-zoom)/.test(at.name) && flat(at.value, 1)) data.push(at.name.slice(5).replace(/-/g, ' ') + ': ' + flat(at.value, 60));
        }
      }
      return flat([words, data.join(', ')].filter(Boolean).join(' · '), 200);
    }
    function chartName(block){
      var fig = block.el.matches && block.el.matches('figure') ? block.el : null;
      var cap = fig ? fig.querySelector('figcaption') : null;
      var svg = block.svg || block.el;
      var title = null;
      for (var k = 0; svg.children && k < svg.children.length; k++) if (tagOf(svg.children[k]) === 'title') title = svg.children[k];
      return flat((cap && cap.textContent) || (svg.getAttribute && svg.getAttribute('aria-label')) || (title && title.textContent) || block.el.textContent, 400);
    }
    function labelOf(el){
      return flat(el.textContent, 200) || flat(el.getAttribute('aria-label'), 200) || flat(el.getAttribute('title'), 200) || flat(el.getAttribute('alt'), 200);
    }
    // What the reference says: the words of the block, and one detail (the point, the cell, the meaning)
    function wordsOf(block){
      var el = block.el;
      var k = block.kind;
      if (k === 'picture') {
        var fc = el.closest('figure') ? el.closest('figure').querySelector('figcaption') : null;
        return { text: [flat(el.getAttribute('alt'), 300), fc ? flat(fc.textContent, 300) : ''].filter(Boolean).join(' \\u2014 ') };
      }
      if (k === 'chart') return { text: chartName(block), detail: block.mark ? markLabel(block.mark, block.svg) : '' };
      if (k === 'stat') {
        var parts = [];
        var nodes = el.childNodes || [];
        for (var i = 0; i < nodes.length; i++) { var t = flat(nodes[i].textContent, 160); if (t) parts.push(t); }
        // Pieces in boxes of their own are set apart; a number followed by its words reads as one line
        return { text: parts.length ? parts.join(ownText(el) ? ' ' : ' \\u00b7 ') : flat(el.textContent, 400) };
      }
      if (k === 'table cell') {
        var tbl = el.closest('table');
        var names = tbl ? columnNames(tbl) : [];
        var name = names[cellIndex(el)];
        var v = flat(el.textContent, 160);
        return { text: rowPairs(el.parentElement, names), detail: name && name !== v ? name + ': ' + v : v };
      }
      if (k === 'table column') return { text: flat(el.textContent, 80) + ': ' + columnValues(el) };
      if (k === 'table row') { var t2 = el.closest('table'); return { text: rowPairs(el, t2 ? columnNames(t2) : []) }; }
      if (k === 'table') return { lines: tableLines(el) };
      if (k === 'button' || k === 'link') return { text: labelOf(el), detail: k === 'link' ? flat(el.getAttribute('href'), 200) : '' };
      if (k === 'term') {
        // The term as the reader sees it, and its meaning (data-tip, else data-explain when it says more)
        var shown = flat(el.textContent, 120) || flat(el.getAttribute('data-explain'), 120);
        var explain = flat(el.getAttribute('data-explain'), 300);
        return { text: shown, detail: flat(el.getAttribute('data-tip'), 300) || (explain.toLowerCase() !== shown.toLowerCase() ? explain : '') };
      }
      if (k === 'file') return { text: labelOf(el), detail: flat(el.getAttribute('data-file-id'), 120) };
      if (k === 'filter bar') {
        var fg = controlGroup(el);
        return { lines: fg ? fg.lines : excerptLines(el), detail: controlledNames(el).join(' \\u00b7 ') };
      }
      if (k === 'checklist item') return { text: checkItemLine(el) };
      var lines = excerptLines(el);
      return lines.length ? { lines: lines } : { text: labelOf(el) };
    }
    // The headings above the block, outermost first (h1 > h2 > h3); a section counts from its own heading
    function headingTrail(block){
      var point = block.el;
      if (block.kind === 'section') point = block.el.querySelector(HEADINGS) || block.el;
      var all = document.querySelectorAll(HEADINGS);
      var stack = [];
      for (var i = 0; i < all.length; i++) {
        var h = all[i];
        if (isOwn(h)) continue;
        // Before the block, or the heading the block sits in (a term inside a heading)
        if (h !== point && !(h.compareDocumentPosition(point) & 4)) continue;
        var level = Number(String(h.tagName).slice(1)) || 6;
        while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
        var text = flat(textOf(h), 120);
        if (text) stack.push({ level: level, text: text, el: h });
      }
      return stack;
    }
    // The section the reader page lists the block under: its [data-section] (the one around it, else
    // the last one before it) when the report marks sections that way, else the last h2 above it
    function readerSection(block, trail){
      var marked = document.querySelectorAll('[data-section]');
      if (marked.length > 0) {
        var sec = block.el.closest('[data-section]');
        if (!sec || isOwn(sec)) {
          sec = null;
          for (var i = 0; i < marked.length; i++) {
            if (marked[i].compareDocumentPosition(block.el) & 4) sec = marked[i];
          }
        }
        return sec ? flat(sec.getAttribute('data-section'), 80) : '';
      }
      for (var k = trail.length - 1; k >= 0; k--) {
        if (trail[k].level === 2) return flat(trail[k].text, 80);
      }
      return '';
    }
    // Only a heading's own id or a single section's own id: never a block's id or a page-wide wrapper
    function anchorFor(block, trail){
      for (var j = trail.length - 1; j >= 0; j--) {
        if (trail[j].level >= 2 && trail[j].el.id) return trail[j].el.id;
      }
      var sec = block.el.closest('section[id],article[id],[data-section][id]');
      if (sec && !isOwn(sec) && sec.querySelectorAll('h1,h2').length <= 1) return sec.id;
      return '';
    }
    function describe(block){
      var trail = headingTrail(block);
      // The h1 is the report's headline: the reference names the report already
      var headings = [];
      for (var i = 0; i < trail.length; i++) if (trail[i].level >= 2) headings.push(trail[i].text);
      var words = wordsOf(block);
      var msg = {
        type: 'pharos:picked',
        headings: headings,
        kind: block.kind,
        text: words.lines ? trimLines(words.lines).join('\\n') : flat(words.text, 400),
        anchor: flat(anchorFor(block, trail), 120),
        section: readerSection(block, trail)
      };
      var detail = flat(words.detail, 300);
      if (detail) msg.detail = detail;
      return msg;
    }
    function accent(){
      return document.documentElement.classList.contains('dark') ? '#6d98f0' : '#1f4e9e';
    }
    function hideMarks(){
      if (box) box.style.display = 'none';
      if (tag) tag.style.display = 'none';
    }
    function showMarks(block){
      if (!document.body) return;
      if (!box) {
        box = document.createElement('div');
        box.setAttribute('data-pharos-pick-outline', '');
        box.setAttribute('aria-hidden', 'true');
        tag = document.createElement('div');
        tag.setAttribute('data-pharos-pick-label', '');
        tag.setAttribute('aria-hidden', 'true');
        document.body.appendChild(box);
        document.body.appendChild(tag);
      }
      var r = block.el.getBoundingClientRect();
      var c = accent();
      var dark = document.documentElement.classList.contains('dark');
      // The outline stays inside the report's width, so a block as wide as the page still shows its sides
      var vw0 = window.innerWidth || document.documentElement.clientWidth || 0;
      var bl = Math.max(1, r.left - 3);
      var bw = r.width + 6 - (bl - (r.left - 3));
      if (vw0 && bl + bw > vw0 - 1) bw = Math.max(0, vw0 - 1 - bl);
      box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid ' + c + ';border-radius:6px;' +
        'top:' + (r.top - 3) + 'px;left:' + bl + 'px;width:' + bw + 'px;height:' + (r.height + 6) + 'px;';
      var d = describe(block);
      // The nearest two headings and the kind; the label stays inside the report's width
      var near = d.headings.slice(-2);
      for (var n = 0; n < near.length; n++) if (near[n].length > 32) near[n] = near[n].slice(0, 31) + '\\u2026';
      var label = (d.headings.length > 2 ? '\\u2026 \\u203a ' : '') + near.concat([d.kind]).join(' \\u203a ');
      tag.textContent = label;
      // The keys that widen and narrow the pick, as a tooltip on the label
      tag.setAttribute('title', '\\u2191 wider \\u00b7 \\u2193 narrower');
      var tagTop = r.top - 26 < 4 ? r.bottom + 6 : r.top - 26;
      var tagLeft = Math.max(4, r.left - 3);
      // A tall block (the report is as tall as its words, the page scrolls it): the label goes by the pointer
      if (lastPoint && r.height > 320) {
        tagTop = Math.max(4, lastPoint.y - 30);
        tagLeft = Math.max(4, lastPoint.x + 12);
      }
      tag.style.cssText = 'position:fixed;pointer-events:auto;z-index:2147483647;max-width:min(520px,calc(100vw - 16px));overflow:hidden;' +
        'white-space:nowrap;text-overflow:ellipsis;padding:2px 8px;border-radius:6px;font:600 12px/18px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;' +
        'background:' + c + ';color:' + (dark ? '#0b0f17' : '#ffffff') + ';top:' + tagTop + 'px;left:' + tagLeft + 'px;';
      var vw = window.innerWidth || document.documentElement.clientWidth || 0;
      var tw = tag.offsetWidth || 0;
      if (vw && tw && tagLeft + tw > vw - 4) tag.style.left = Math.max(4, vw - 4 - tw) + 'px';
    }
    function onBlocked(ev){
      if (!picking) return;
      ev.preventDefault();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      if (ev.type !== 'click') return;
      // The block as widened or narrowed with the arrow keys, while the pointer is still on it
      var block = current && (isOwn(ev.target) || current.el.contains(ev.target)) ? current : blockAt(ev.target);
      if (!block) return;
      var msg = describe(block);
      stop();
      window.parent.postMessage(msg, '*');
    }
    function onMove(ev){
      if (!picking) return;
      if (typeof ev.clientX === 'number') lastPoint = { x: ev.clientX, y: ev.clientY };
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      // On the label: the outline stays where it is, so its tooltip can be read and a click picks it
      if (isOwn(ev.target)) return;
      // Still inside the widened block: it stays widened
      if (current && ladder.indexOf(current) > 0 && current.el.contains(ev.target)) return;
      var block = blockAt(ev.target);
      if (block && current && ladder.length && block.el === ladder[0].el) { showMarks(current); return; }
      ladder = block ? [block] : [];
      current = block;
      if (block) showMarks(block); else hideMarks();
    }
    // \\u2191 (or Alt + wheel up) takes the box around the hovered block; \\u2193 steps back in
    function wider(){
      if (!current) return;
      var i = ladder.indexOf(current);
      var next = ladder[i + 1] || widerBlock(current);
      if (!next) return;
      if (!ladder[i + 1]) ladder.push(next);
      current = next;
      showMarks(current);
    }
    function narrower(){
      var i = ladder.indexOf(current);
      if (i <= 0) return;
      current = ladder[i - 1];
      showMarks(current);
    }
    var lastWheel = -1000;
    function onWheel(ev){
      if (!picking || !ev.altKey || !ev.deltaY) return;
      ev.preventDefault();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      var now = Date.now();
      if (now - lastWheel < 150) return;
      lastWheel = now;
      if (ev.deltaY < 0) wider(); else narrower();
    }
    function onHover(ev){
      if (!picking) return;
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    }
    function onKey(ev){
      if (!picking) return;
      if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        if (ev.key === 'ArrowUp') wider(); else narrower();
        return;
      }
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      stop();
      window.parent.postMessage({ type: 'pharos:pick-cancel' }, '*');
    }
    function start(){
      if (picking) return;
      picking = true;
      for (var i = 0; i < BLOCK_EVENTS.length; i++) window.addEventListener(BLOCK_EVENTS[i], onBlocked, true);
      for (var j = 0; j < HOVER_EVENTS.length; j++) window.addEventListener(HOVER_EVENTS[j], onHover, true);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('wheel', onWheel, { capture: true, passive: false });
      document.documentElement.setAttribute('data-pharos-picking', '');
      try {
        cursorStyle = document.createElement('style');
        cursorStyle.textContent = 'html[data-pharos-picking],html[data-pharos-picking] *{cursor:crosshair!important}';
        (document.head || document.documentElement).appendChild(cursorStyle);
      } catch (e) {}
    }
    function stop(){
      if (!picking) return;
      picking = false;
      for (var i = 0; i < BLOCK_EVENTS.length; i++) window.removeEventListener(BLOCK_EVENTS[i], onBlocked, true);
      for (var j = 0; j < HOVER_EVENTS.length; j++) window.removeEventListener(HOVER_EVENTS[j], onHover, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('wheel', onWheel, { capture: true, passive: false });
      current = null;
      ladder = [];
      document.documentElement.removeAttribute('data-pharos-picking');
      if (cursorStyle && cursorStyle.parentNode) cursorStyle.parentNode.removeChild(cursorStyle);
      cursorStyle = null;
      if (box && box.parentNode) box.parentNode.removeChild(box);
      if (tag && tag.parentNode) tag.parentNode.removeChild(tag);
      box = null;
      tag = null;
    }
    window.addEventListener('message', function(ev){
      if (!ev || ev.source !== window.parent || !ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'pharos:pick-start') start();
      else if (ev.data.type === 'pharos:pick-end') stop();
      else if (ev.data.type === 'pharos:pick-wider' && picking) wider();
      else if (ev.data.type === 'pharos:pick-narrower' && picking) narrower();
    });
  })();
  // ---- End of pick mode ----
`;

const PHAROS_BRIDGE_MARKER = 'data-pharos-bridge="1"';

const PHAROS_MEDIA_RUNTIME_MARKER = 'data-pharos-media-runtime="1"';
const PHAROS_MEDIA_RUNTIME_TAG_RE =
  /<script\b[^>]*\bdata-pharos-media-runtime\s*=\s*["']?1["']?[^>]*>/i;

const PHAROS_MEDIA_RUNTIME_BODY = `
  function fmtMoClock(sec){
    var s = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function wireVideoAndMotion(){
    var reducedMotion = false;
    try {
      reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {}

    // 1. Swiss Base Kit .video-brief chapter seeking ([data-seek="<seconds>"])
    var briefs = document.querySelectorAll('.video-brief');
    for (var bi = 0; bi < briefs.length; bi++) {
      (function(brief){
        if (brief.__pharosVideoWired) return;
        brief.__pharosVideoWired = true;
        var media = brief.querySelector('video, audio');
        var btns = [].slice.call(brief.querySelectorAll('[data-seek]'));
        var chapWrap = brief.querySelector('.video-chapters');
        if (chapWrap && btns.length >= 6) chapWrap.setAttribute('data-vb-cols', '2');
        if (!media || !btns.length) return;
        var marks = btns.map(function(b){
          return { el: b, sec: Math.max(0, parseFloat(b.getAttribute('data-seek') || '0') || 0) };
        });
        function syncPressed(curSec){
          var activeIdx = 0;
          for (var i = 0; i < marks.length; i++) {
            if (curSec + 0.15 >= marks[i].sec) activeIdx = i;
          }
          for (var j = 0; j < marks.length; j++) {
            marks[j].el.setAttribute('aria-pressed', j === activeIdx ? 'true' : 'false');
          }
        }
        for (var i = 0; i < marks.length; i++) {
          (function(mark){
            mark.el.addEventListener('click', function(){
              try { media.currentTime = mark.sec; } catch (e) {}
              syncPressed(mark.sec);
              try {
                var p = media.play();
                if (p && typeof p.catch === 'function') p.catch(function(){});
              } catch (e) {}
            });
          })(marks[i]);
        }
        media.addEventListener('timeupdate', function(){ syncPressed(media.currentTime || 0); });
        syncPressed(0);
      })(briefs[bi]);
    }

    // 2. Unified Swiss player skin for Impulse interactive video players (v1.3 / v1.4 / future semantic slots)
    (function enhanceImpulsePlayers(){
      if (!document.querySelectorAll) return;
      function hasClassSuffix(el, suffix){
        if (!el || !el.getAttribute) return false;
        var cls = String(el.getAttribute('class') || '').trim();
        if (!cls) return false;
        var parts = cls.split(/\\s+/);
        for (var i = 0; i < parts.length; i++) {
          var tok = parts[i];
          if (tok.length > suffix.length && tok.slice(tok.length - suffix.length) === suffix) return true;
        }
        return false;
      }
      function findFirstBySuffix(root, suffix){
        if (!root || !root.querySelectorAll) return null;
        var list = root.querySelectorAll('[class*="' + suffix + '"]');
        for (var i = 0; i < list.length; i++) {
          if (hasClassSuffix(list[i], suffix)) return list[i];
        }
        return null;
      }
      function domDepth(el){
        var d = 0;
        for (var cur = el; cur && cur.parentElement; cur = cur.parentElement) d++;
        return d;
      }
      var candidates = [];
      function addWrap(el){
        if (!el || el.nodeType !== 1) return;
        if (el.closest && el.closest('pre,code')) return;
        if (candidates.indexOf(el) === -1) candidates.push(el);
      }
      var explicit = document.querySelectorAll('[data-pharos-player="impulse"]');
      for (var ei = 0; ei < explicit.length; ei++) addWrap(explicit[ei]);
      var impulseHosts = document.querySelectorAll('[data-pharos-impulse]');
      for (var hi = 0; hi < impulseHosts.length; hi++) {
        var foundId = impulseHosts[hi].querySelectorAll('[id$="_wrap"]');
        for (var fi = 0; fi < foundId.length; fi++) addWrap(foundId[fi]);
        var foundCls = impulseHosts[hi].querySelectorAll('[class*="-wrap"]');
        for (var fci = 0; fci < foundCls.length; fci++) {
          if (hasClassSuffix(foundCls[fci], '-wrap')) addWrap(foundCls[fci]);
        }
      }
      var standaloneWraps = document.querySelectorAll('[id$="_wrap"]');
      for (var wi = 0; wi < standaloneWraps.length; wi++) {
        var sw = standaloneWraps[wi];
        if (sw.querySelector('[id$="_stage"]') && (findFirstBySuffix(sw, '-ctrl') || sw.querySelector('[id$="_scenes"]') || findFirstBySuffix(sw, '-scenes'))) {
          addWrap(sw);
        }
      }
      // Process innermost candidate wrappers first so outer .video-wrap containers never steal or double-bind controls
      candidates.sort(function(a, b){ return domDepth(b) - domDepth(a); });

      for (var ci = 0; ci < candidates.length; ci++) {
        (function(wrap){
          var frame = wrap.querySelector('[data-pharos-player-slot="stage"]') || wrap.querySelector('[id$="_frame"]') || findFirstBySuffix(wrap, '-frame');
          var ctrl = wrap.querySelector('[data-pharos-player-slot="controls"]') || findFirstBySuffix(wrap, '-ctrl');
          if (!frame || !ctrl) return;
          if (!wrap.__pharosImpulseSkinned && (ctrl.__pharosImpulseCtrlSkinned || frame.__pharosImpulseFrameSkinned)) return;
          var tb = wrap.querySelector('[data-pharos-player-slot="toolbar"]') || findFirstBySuffix(wrap, '-tb');
          var scenes = wrap.querySelector('[data-pharos-player-slot="chapters"]') || wrap.querySelector('[id$="_scenes"]') || findFirstBySuffix(wrap, '-scenes');
          var meta = wrap.querySelector('[data-pharos-player-slot="meta"]') || findFirstBySuffix(wrap, '-meta');
          var hud = frame.querySelector('[data-pharos-player-slot="hud"]') || frame.querySelector('[id$="_hud"]') || findFirstBySuffix(frame, '-hud');
          var playBtn = ctrl.querySelector('[data-pharos-player-slot="play"]') || ctrl.querySelector('[id$="_play"]') || ctrl.querySelector('button');
          var rateBtn = ctrl.querySelector('[data-pharos-player-slot="rate"]') || ctrl.querySelector('[id$="_rate"]');
          var scrubEl = ctrl.querySelector('[data-pharos-player-slot="scrub"]') || ctrl.querySelector('input[type="range"]');
          var timeEl = ctrl.querySelector('[data-pharos-player-slot="time"]') || ctrl.querySelector('[id$="_time"]') || findFirstBySuffix(ctrl, '-time');
          var sfxBtn = wrap.querySelector('[id$="_sfxBtn"]');
          var xrayBtn = wrap.querySelector('[id$="_xrayBtn"]');
          var xrayEl = frame.querySelector('[id$="_xray"]') || findFirstBySuffix(frame, '-xray');

          function makeSvgEl(tag, attrs){
            var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (var k in attrs) {
              if (Object.prototype.hasOwnProperty.call(attrs, k)) el.setAttribute(k, String(attrs[k]));
            }
            return el;
          }
          function makePlayerIcon(kind){
            var svg = makeSvgEl('svg', {
              viewBox: '0 0 16 16',
              width: '14',
              height: '14',
              fill: 'none',
              stroke: 'currentColor',
              'stroke-width': '1.4',
              'stroke-linecap': 'square',
              'aria-hidden': 'true'
            });
            svg.setAttribute('class', 'pharos-pl-ic');
            if (kind === 'sliders') {
              svg.appendChild(makeSvgEl('line', { x1: 2, y1: 4, x2: 14, y2: 4 }));
              svg.appendChild(makeSvgEl('rect', { x: 9, y: 2.5, width: 3, height: 3, fill: 'var(--ph-pl-surface)' }));
              svg.appendChild(makeSvgEl('line', { x1: 2, y1: 8, x2: 14, y2: 8 }));
              svg.appendChild(makeSvgEl('rect', { x: 4, y: 6.5, width: 3, height: 3, fill: 'var(--ph-pl-surface)' }));
              svg.appendChild(makeSvgEl('line', { x1: 2, y1: 12, x2: 14, y2: 12 }));
              svg.appendChild(makeSvgEl('rect', { x: 8, y: 10.5, width: 3, height: 3, fill: 'var(--ph-pl-surface)' }));
            } else if (kind === 'speed') {
              svg.appendChild(makeSvgEl('path', { d: 'M2.5 11.5a5.5 5.5 0 1 1 11 0' }));
              svg.appendChild(makeSvgEl('line', { x1: 8, y1: 10.5, x2: 11.2, y2: 6.8 }));
              svg.appendChild(makeSvgEl('circle', { cx: 8, cy: 10.5, r: 1, fill: 'currentColor', stroke: 'none' }));
            } else if (kind === 'auto') {
              svg.appendChild(makeSvgEl('path', { d: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10' }));
            } else if (kind === 'desktop') {
              svg.appendChild(makeSvgEl('rect', { x: 2, y: 3.5, width: 12, height: 7.5 }));
              svg.appendChild(makeSvgEl('line', { x1: 5.5, y1: 13, x2: 10.5, y2: 13 }));
            } else if (kind === 'tablet') {
              svg.appendChild(makeSvgEl('rect', { x: 3, y: 2.5, width: 10, height: 11 }));
              svg.appendChild(makeSvgEl('line', { x1: 7.2, y1: 11.2, x2: 8.8, y2: 11.2 }));
            } else if (kind === 'mobile') {
              svg.appendChild(makeSvgEl('rect', { x: 4.5, y: 2, width: 7, height: 12 }));
              svg.appendChild(makeSvgEl('line', { x1: 7.2, y1: 11.8, x2: 8.8, y2: 11.8 }));
            } else if (kind === 'sfx-on') {
              svg.appendChild(makeSvgEl('polygon', { points: '2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10', fill: 'currentColor', stroke: 'none' }));
              svg.appendChild(makeSvgEl('path', { d: 'M11.2 5.6a3.2 3.2 0 0 1 0 4.8' }));
              svg.appendChild(makeSvgEl('path', { d: 'M13.1 3.8a5.8 5.8 0 0 1 0 8.4' }));
            } else if (kind === 'sfx-off') {
              svg.appendChild(makeSvgEl('polygon', { points: '2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10', fill: 'currentColor', stroke: 'none' }));
              svg.appendChild(makeSvgEl('line', { x1: 11, y1: 5.5, x2: 14.5, y2: 10.5 }));
              svg.appendChild(makeSvgEl('line', { x1: 14.5, y1: 5.5, x2: 11, y2: 10.5 }));
            } else if (kind === 'xray') {
              svg.appendChild(makeSvgEl('rect', { x: 2.5, y: 2.5, width: 11, height: 11 }));
              svg.appendChild(makeSvgEl('line', { x1: 2.5, y1: 8, x2: 13.5, y2: 8 }));
              svg.appendChild(makeSvgEl('line', { x1: 8, y1: 2.5, x2: 8, y2: 13.5 }));
            }
            return svg;
          }

          var formattingChapters = false;
          function formatChapters(){
            if (!scenes || formattingChapters) return;
            formattingChapters = true;
            try {
              var btns = scenes.querySelectorAll('button');
              if (btns.length >= 6) scenes.setAttribute('data-pharos-pl-cols', '2');
              else scenes.removeAttribute('data-pharos-pl-cols');
              var usesActiveClass = false;
              for (var ai = 0; ai < btns.length; ai++) {
                if (btns[ai].classList && btns[ai].classList.contains('active')) {
                  usesActiveClass = true;
                  break;
                }
              }
              for (var i = 0; i < btns.length; i++) {
                var btn = btns[i];
                var numStr = String(i + 1);
                var paddedNum = numStr.length < 2 ? '0' + numStr : numStr;
                btn.setAttribute('data-pharos-player-slot', 'chapter');
                if (usesActiveClass) {
                  if (btn.classList && btn.classList.contains('active')) btn.setAttribute('aria-current', 'step');
                  else btn.removeAttribute('aria-current');
                }
                var existingIdx = btn.querySelector('.pharos-pl-ch-idx');
                var existingLab = btn.querySelector('.pharos-pl-ch-lab');
                if (btn.getAttribute('data-pharos-ch-formatted') === '1' && existingIdx && existingLab) {
                  if (existingIdx.textContent !== paddedNum) existingIdx.textContent = paddedNum;
                  continue;
                }
                var raw = String(btn.textContent || '').replace(/\\s+/g, ' ').trim();
                var layoutMatch = /\\s*\\[([a-z][a-z0-9]*(?:-[a-z0-9]+)+|chambers)\\]\\s*$/.exec(raw);
                var title = raw;
                if (layoutMatch) {
                  btn.setAttribute('data-pharos-layout', layoutMatch[1]);
                  title = raw.slice(0, layoutMatch.index).trim();
                }
                var leadNumMatch = /^(0?\\d{1,2})\\s*(?:[.)\\u00b7:\\u2013\\u2014-])\\s+/.exec(title);
                if (leadNumMatch && Number(leadNumMatch[1]) === i + 1) {
                  title = title.slice(leadNumMatch[0].length).trim();
                }
                if (!title) title = 'Scene ' + (i + 1);
                btn.setAttribute('title', title);
                while (btn.firstChild) btn.removeChild(btn.firstChild);
                var idxSpan = document.createElement('span');
                idxSpan.className = 'pharos-pl-ch-idx';
                idxSpan.textContent = paddedNum;
                var labSpan = document.createElement('span');
                labSpan.className = 'pharos-pl-ch-lab';
                labSpan.textContent = title;
                btn.appendChild(idxSpan);
                btn.appendChild(labSpan);
                btn.setAttribute('data-pharos-ch-formatted', '1');
              }
            } finally {
              formattingChapters = false;
            }
          }

          if (wrap.__pharosImpulseSkinned) {
            formatChapters();
            return;
          }
          wrap.__pharosImpulseSkinned = true;
          ctrl.__pharosImpulseCtrlSkinned = true;
          frame.__pharosImpulseFrameSkinned = true;
          wrap.setAttribute('data-pharos-player-skinned', '1');
          frame.setAttribute('data-pharos-player-slot', 'stage');
          ctrl.setAttribute('data-pharos-player-slot', 'controls');
          if (playBtn) playBtn.setAttribute('data-pharos-player-slot', 'play');
          if (rateBtn) rateBtn.setAttribute('data-pharos-player-slot', 'rate');
          if (scrubEl) scrubEl.setAttribute('data-pharos-player-slot', 'scrub');
          if (timeEl) timeEl.setAttribute('data-pharos-player-slot', 'time');
          if (scenes) scenes.setAttribute('data-pharos-player-slot', 'chapters');
          if (tb) {
            tb.setAttribute('data-pharos-player-slot', 'toolbar');
            var tbBtns = tb.querySelectorAll('button');
            for (var ti = 0; ti < tbBtns.length; ti++) tbBtns[ti].setAttribute('data-pharos-player-btn', '1');
            var vbadgeNodes = tb.querySelectorAll('[class*="-vbadge"]');
            for (var vi = 0; vi < vbadgeNodes.length; vi++) {
              if (hasClassSuffix(vbadgeNodes[vi], '-vbadge')) vbadgeNodes[vi].setAttribute('data-pharos-player-vibe', '1');
            }
          }
          if (meta) meta.setAttribute('data-pharos-player-slot', 'meta');
          if (hud) hud.setAttribute('data-pharos-player-slot', 'hud');

          var dismissCover = function(){};

          function isSafeCoverUrl(raw){
            if (typeof raw !== 'string') return false;
            var s = raw.trim();
            if (!s || /[\\r\\n\\t\\x00-\\x1f]/.test(s)) return false;
            if (/^\\/api\\/files\\/[A-Za-z0-9_%-]+\\/content(?:[?#].*)?$/.test(s)) return true;
            if (/^https?:\\/\\/\\S+$/i.test(s)) return true;
            if (/^data:image\\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+\\/=]+$/i.test(s)) return true;
            return false;
          }
          function readFirstPoster(el, names){
            if (!el || !el.getAttribute) return '';
            for (var i = 0; i < names.length; i++) {
              var v = el.getAttribute(names[i]);
              if (isSafeCoverUrl(v)) return String(v).trim();
            }
            return '';
          }
          function isAmbiguousMultiPlayerContainer(el){
            if (!el || el === wrap || !el.querySelectorAll) return false;
            var controls = el.querySelectorAll('[id$="_ctrl"], [class*="-ctrl"]');
            var playerCount = 0;
            for (var ci2 = 0; ci2 < controls.length; ci2++) {
              var c2 = controls[ci2];
              if (c2 && c2.querySelector && c2.querySelector('input[type="range"]')) {
                playerCount++;
                if (playerCount > 1) return true;
              }
            }
            return false;
          }
          function resolveOwnedPosters(startEl){
            var DESKTOP_ATTRS = ['data-pharos-poster', 'data-impulse-poster', 'data-poster-src'];
            var MOBILE_ATTRS = ['data-pharos-poster-mobile', 'data-impulse-poster-mobile'];
            var cur = startEl;
            var hops = 0;
            while (cur && cur.nodeType === 1 && hops < 6) {
              var tag = cur.tagName ? cur.tagName.toUpperCase() : '';
              if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') break;
              if (cur !== startEl) {
                if (
                  cur.getAttribute('data-pharos-player-skinned') === '1' ||
                  cur.getAttribute('data-pharos-player') === 'impulse'
                ) {
                  break;
                }
                if (isAmbiguousMultiPlayerContainer(cur)) break;
              }
              var d = readFirstPoster(cur, DESKTOP_ATTRS);
              var m = readFirstPoster(cur, MOBILE_ATTRS);
              if (d || m) return { desktop: d, mobile: m };
              if ((cur.hasAttribute && cur.hasAttribute('data-pharos-impulse')) || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'FIGURE') break;
              cur = cur.parentElement;
              hops++;
            }
            return { desktop: '', mobile: '' };
          }
          var ownedPosters = resolveOwnedPosters(wrap);
          var posterDesktop = ownedPosters.desktop;
          var posterMobile = ownedPosters.mobile;

          if ((posterDesktop || posterMobile) && !frame.querySelector('[data-pharos-player-slot="cover"]')) {
            var coverBtn = document.createElement('button');
            coverBtn.type = 'button';
            coverBtn.className = 'pharos-pl-cover';
            coverBtn.setAttribute('data-pharos-player-slot', 'cover');
            coverBtn.setAttribute('aria-label', 'Play video');
            coverBtn.setAttribute('title', 'Play video');
            var coverImg = document.createElement('img');
            coverImg.className = 'pharos-pl-cover-img';
            coverImg.alt = '';
            coverImg.setAttribute('decoding', 'async');
            var coverPlay = document.createElement('span');
            coverPlay.className = 'pharos-pl-cover-play';
            coverPlay.setAttribute('aria-hidden', 'true');
            coverBtn.appendChild(coverImg);
            coverBtn.appendChild(coverPlay);

            var coverDismissed = false;
            var failedPosterUrls = Object.create(null);
            var activePosterUrl = '';

            dismissCover = function(){
              if (coverDismissed) return;
              var hadFocus = Boolean(
                document.activeElement &&
                (document.activeElement === coverBtn || coverBtn.contains(document.activeElement)),
              );
              coverDismissed = true;
              coverBtn.hidden = true;
              coverBtn.setAttribute('data-pharos-cover-hidden', '1');
              if (hadFocus) {
                var focusTarget = playBtn || scrubEl || wrap;
                if (focusTarget && typeof focusTarget.focus === 'function') {
                  try { focusTarget.focus(); } catch (e) {}
                }
              }
            };

            function isMobileStage(){
              return Boolean(
                (frame.classList && frame.classList.contains('mobile')) ||
                String(frame.getAttribute('data-vp') || '').toLowerCase() === 'mobile',
              );
            }
            function chooseCoverUrl(){
              var primary = isMobileStage() ? (posterMobile || posterDesktop) : (posterDesktop || posterMobile);
              var fallback = primary === posterMobile ? posterDesktop : posterMobile;
              if (primary && !failedPosterUrls[primary]) return primary;
              if (fallback && !failedPosterUrls[fallback]) return fallback;
              return '';
            }
            function syncCoverUrl(){
              if (coverDismissed) return;
              var nextUrl = chooseCoverUrl();
              if (!nextUrl) {
                dismissCover();
                return;
              }
              if (activePosterUrl !== nextUrl) {
                activePosterUrl = nextUrl;
                coverImg.setAttribute('src', nextUrl);
                coverBtn.setAttribute('data-pharos-cover-variant', nextUrl === posterMobile && posterMobile !== posterDesktop ? 'mobile' : 'desktop');
              }
            }

            coverImg.addEventListener('error', function(){
              if (activePosterUrl) failedPosterUrls[activePosterUrl] = true;
              activePosterUrl = '';
              syncCoverUrl();
            });
            coverBtn.addEventListener('keydown', function(ev){
              if (!ev) return;
              if (ev.key === ' ' || ev.code === 'Space') {
                ev.preventDefault();
                ev.stopPropagation();
                coverBtn.click();
              }
            });
            coverBtn.addEventListener('click', function(){
              dismissCover();
              if (playBtn) {
                var alreadyPlaying = /pause/i.test(String(playBtn.textContent || ''));
                if (!alreadyPlaying) playBtn.click();
                if (typeof playBtn.focus === 'function') {
                  try { playBtn.focus(); } catch (e) {}
                }
              }
            });

            syncCoverUrl();
            if (!coverDismissed) {
              frame.appendChild(coverBtn);
              if (typeof MutationObserver !== 'undefined') {
                try {
                  var coverMo = new MutationObserver(syncCoverUrl);
                  coverMo.observe(frame, { attributes: true, attributeFilter: ['class', 'data-vp'] });
                } catch (e) {}
              }
            }
          }

          function syncPlayState(){
            if (!playBtn) return;
            var isOn = /pause/i.test(String(playBtn.textContent || ''));
            playBtn.setAttribute('data-pharos-playing', isOn ? '1' : '0');
            playBtn.setAttribute('aria-label', isOn ? 'Pause' : 'Play');
            playBtn.setAttribute('title', isOn ? 'Pause (Space)' : 'Play (Space)');
            if (isOn) dismissCover();
          }
          if (playBtn) {
            syncPlayState();
            playBtn.addEventListener('click', function(){
              dismissCover();
              setTimeout(syncPlayState, 0);
            });
            if (typeof MutationObserver !== 'undefined') {
              try {
                var playMo = new MutationObserver(syncPlayState);
                playMo.observe(playBtn, { childList: true, characterData: true, subtree: true });
              } catch (e) {}
            }
          }
          if (scenes) {
            scenes.addEventListener('click', function(){ dismissCover(); });
          }

          // Impulse boots with clock.seek(0.45) for thumbnail capture, leaving the scrubber thumb
          // visibly off 0:00 and clipping the opening spoken word on first Play. Reset cleanly to
          // 0:00 when the slider declared value="0" and the user has not interacted yet.
          var userTouchedTimeline = false;
          var resettingCursor = false;
          function markTimelineTouched(){
            if (!resettingCursor) {
              userTouchedTimeline = true;
              dismissCover();
            }
          }
          wrap.addEventListener('keydown', function(ev){
            if (!ev) return;
            var tgt = ev.target;
            if (tgt && tgt.closest && tgt.closest('[data-pharos-player-slot="drawer"], [data-pharos-player-slot="options"]')) {
              return;
            }
            if (ev.code === 'Space' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || /^[1-9]$/.test(ev.key || '')) {
              userTouchedTimeline = true;
              dismissCover();
            }
          }, true);
          if (scrubEl) {
            var initValAttr = scrubEl.getAttribute('value');
            var defaultStartZero =
              initValAttr === null ||
              initValAttr === '' ||
              Math.abs(parseFloat(initValAttr) || 0) < 0.01;
            scrubEl.addEventListener('pointerdown', markTimelineTouched);
            scrubEl.addEventListener('mousedown', markTimelineTouched);
            scrubEl.addEventListener('keydown', function(ev){
              if (!ev) return;
              var k = ev.key || '';
              if (
                k === 'ArrowLeft' ||
                k === 'ArrowRight' ||
                k === 'ArrowUp' ||
                k === 'ArrowDown' ||
                k === 'Home' ||
                k === 'End' ||
                k === 'PageUp' ||
                k === 'PageDown'
              ) {
                markTimelineTouched();
              }
            });
            scrubEl.addEventListener('input', markTimelineTouched);
            if (playBtn) playBtn.addEventListener('click', markTimelineTouched);
            if (scenes) scenes.addEventListener('click', markTimelineTouched);
            function resetInitialCursor(){
              if (userTouchedTimeline || !defaultStartZero) return;
              var isOn = Boolean(playBtn && /pause/i.test(String(playBtn.textContent || '')));
              if (isOn) return;
              var minVal = parseFloat(scrubEl.getAttribute('min') || '0') || 0;
              var curVal = parseFloat(scrubEl.value || '0');
              if (isFinite(curVal) && curVal > minVal && curVal <= minVal + 1.0) {
                resettingCursor = true;
                try {
                  scrubEl.value = String(minVal);
                  scrubEl.dispatchEvent(new Event('input', { bubbles: true }));
                } catch (e) {} finally {
                  resettingCursor = false;
                }
              }
            }
            resetInitialCursor();
            setTimeout(resetInitialCursor, 0);
          }

          var optBtnRef = null;
          var activeRateVal = 1;
          var activeXrayOn = false;
          function syncCustomIndicator(){
            if (!optBtnRef) return;
            var hasCustom = activeXrayOn || Math.abs(activeRateVal - 1) > 0.01;
            if (hasCustom) optBtnRef.setAttribute('data-pharos-has-custom', '1');
            else optBtnRef.removeAttribute('data-pharos-has-custom');
          }

          function syncXrayState(){
            var on = Boolean((xrayBtn && xrayBtn.classList && xrayBtn.classList.contains('active')) || (xrayEl && xrayEl.classList && xrayEl.classList.contains('on')));
            activeXrayOn = on;
            if (on) wrap.setAttribute('data-pharos-player-xray', '1');
            else wrap.removeAttribute('data-pharos-player-xray');
            if (xrayBtn) xrayBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
            syncCustomIndicator();
          }
          syncXrayState();
          if (xrayBtn) {
            xrayBtn.addEventListener('click', function(){ setTimeout(syncXrayState, 0); });
            if (typeof MutationObserver !== 'undefined') {
              try {
                var xrayMo = new MutationObserver(syncXrayState);
                xrayMo.observe(xrayBtn, { attributes: true, attributeFilter: ['class'] });
              } catch (e) {}
            }
          }
          if (xrayEl && typeof MutationObserver !== 'undefined') {
            try {
              var xrayElMo = new MutationObserver(syncXrayState);
              xrayElMo.observe(xrayEl, { attributes: true, attributeFilter: ['class'] });
            } catch (e) {}
          }

          function setButtonIconLabel(btn, iconKind, labelText, titleText){
            while (btn.firstChild) btn.removeChild(btn.firstChild);
            btn.appendChild(makePlayerIcon(iconKind));
            if (labelText) {
              var sp = document.createElement('span');
              sp.textContent = labelText;
              btn.appendChild(sp);
            }
            if (titleText) {
              btn.setAttribute('title', titleText);
              btn.setAttribute('aria-label', titleText);
            }
          }

          var formattingSfx = false;
          function syncSfxBtn(){
            if (!sfxBtn || formattingSfx) return;
            var isOn = Boolean(sfxBtn.classList && sfxBtn.classList.contains('active'));
            var nextState = isOn ? '1' : '0';
            if (sfxBtn.getAttribute('data-pharos-sfx-state') === nextState && sfxBtn.querySelector('.pharos-pl-ic')) {
              return;
            }
            formattingSfx = true;
            try {
              sfxBtn.setAttribute('data-pharos-sfx-state', nextState);
              sfxBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
              setButtonIconLabel(sfxBtn, isOn ? 'sfx-on' : 'sfx-off', 'SFX', isOn ? 'Sound effects: On' : 'Sound effects: Off');
            } finally {
              formattingSfx = false;
            }
          }
          if (sfxBtn) {
            syncSfxBtn();
            sfxBtn.addEventListener('click', function(){ setTimeout(syncSfxBtn, 0); });
            if (typeof MutationObserver !== 'undefined') {
              try {
                var sfxMo = new MutationObserver(syncSfxBtn);
                sfxMo.observe(sfxBtn, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true });
              } catch (e) {}
            }
          }
          if (xrayBtn && !xrayBtn.querySelector('.pharos-pl-ic')) {
            setButtonIconLabel(xrayBtn, 'xray', 'X-Ray', 'Toggle Live DOM X-Ray');
          }

          if (tb) {
            var vpBtns = [];
            var toolBtns = [];
            var allTbBtns = [].slice.call(tb.querySelectorAll('button'));
            for (var bi3 = 0; bi3 < allTbBtns.length; bi3++) {
              var tbBtn = allTbBtns[bi3];
              var vpMode = null;
              for (var ai2 = 0; ai2 < tbBtn.attributes.length; ai2++) {
                var an = tbBtn.attributes[ai2].name;
                if (/^data-[a-z0-9_-]+-vp$/i.test(an)) {
                  vpMode = String(tbBtn.attributes[ai2].value || '').toLowerCase();
                  break;
                }
              }
              if (vpMode === 'auto' || vpMode === 'desktop' || vpMode === 'tablet' || vpMode === 'mobile') {
                var vpMeta = vpMode === 'auto'
                  ? { label: 'Auto', title: 'Auto viewport' }
                  : vpMode === 'desktop'
                    ? { label: '16:9', title: 'Desktop 16:9' }
                    : vpMode === 'tablet'
                      ? { label: '4:3', title: 'Tablet 4:3' }
                      : { label: '9:16', title: 'Mobile 9:16' };
                setButtonIconLabel(tbBtn, vpMode, vpMeta.label, vpMeta.title);
                vpBtns.push(tbBtn);
              } else {
                toolBtns.push(tbBtn);
              }
            }
            if (vpBtns.length > 0) {
              var vpRow = document.createElement('div');
              vpRow.className = 'pharos-pl-sec';
              vpRow.setAttribute('data-pharos-player-slot', 'view-row');
              var vpHead = document.createElement('div');
              vpHead.className = 'pharos-pl-sec-head';
              vpHead.appendChild(makePlayerIcon('desktop'));
              var vpHeadLab = document.createElement('span');
              vpHeadLab.textContent = 'View';
              vpHead.appendChild(vpHeadLab);
              var vpGrid = document.createElement('div');
              vpGrid.className = 'pharos-pl-vp-grid';
              for (var vpi = 0; vpi < vpBtns.length; vpi++) vpGrid.appendChild(vpBtns[vpi]);
              function syncVpPressed(){
                for (var vi2 = 0; vi2 < vpBtns.length; vi2++) {
                  var vb = vpBtns[vi2];
                  vb.setAttribute('aria-pressed', (vb.classList && vb.classList.contains('active')) ? 'true' : 'false');
                }
              }
              syncVpPressed();
              vpGrid.addEventListener('click', function(){ setTimeout(syncVpPressed, 0); });
              if (typeof MutationObserver !== 'undefined') {
                try {
                  var vpMo = new MutationObserver(syncVpPressed);
                  vpMo.observe(vpGrid, { attributes: true, subtree: true, attributeFilter: ['class'] });
                } catch (e) {}
              }
              vpRow.appendChild(vpHead);
              vpRow.appendChild(vpGrid);
              tb.insertBefore(vpRow, tb.firstChild);
            }
            if (toolBtns.length > 0) {
              var toolRow = document.createElement('div');
              toolRow.className = 'pharos-pl-tools';
              for (var tli = 0; tli < toolBtns.length; tli++) toolRow.appendChild(toolBtns[tli]);
              tb.appendChild(toolRow);
            }
          }

          if (tb || meta || rateBtn) {
            var drawer = wrap.querySelector('[data-pharos-player-slot="drawer"]');
            if (!drawer) {
              drawer = document.createElement('div');
              drawer.className = 'pharos-pl-drawer';
              drawer.setAttribute('data-pharos-player-slot', 'drawer');
              drawer.setAttribute('role', 'group');
              drawer.setAttribute('aria-label', 'Player settings');
              drawer.hidden = true;
            }
            if (!drawer.id) {
              var did = ci + 1;
              while (document.getElementById('pharos-pl-drawer-' + did)) did++;
              drawer.id = 'pharos-pl-drawer-' + did;
            }

            // Speed controls live inside the floating dropdown so changing 1x -> 1.25x never shifts the transport rail
            if (rateBtn && !drawer.querySelector('[data-pharos-player-slot="speed-row"]')) {
              var SPEED_OPTS = [0.75, 1, 1.25, 1.5];
              var speedRow = document.createElement('div');
              speedRow.className = 'pharos-pl-sec';
              speedRow.setAttribute('data-pharos-player-slot', 'speed-row');
              var speedHead = document.createElement('div');
              speedHead.className = 'pharos-pl-sec-head';
              speedHead.appendChild(makePlayerIcon('speed'));
              var speedLab = document.createElement('span');
              speedLab.textContent = 'Speed';
              speedHead.appendChild(speedLab);
              var speedGrid = document.createElement('div');
              speedGrid.className = 'pharos-pl-rate-grid';
              var speedBtns = [];
              var rateFallback = false;
              function parseRateText(){
                var m = /(\\d+(?:\\.\\d+)?)/.exec(String(rateBtn.textContent || ''));
                return m ? parseFloat(m[1]) : 1;
              }
              function syncRateUi(){
                var cur = parseRateText();
                activeRateVal = cur;
                var matched = false;
                for (var si2 = 0; si2 < speedBtns.length; si2++) {
                  var sb = speedBtns[si2];
                  var val = parseFloat(sb.getAttribute('data-pharos-rate-opt') || '1');
                  var isCur = Math.abs(val - cur) < 0.01;
                  if (isCur) matched = true;
                  sb.setAttribute('aria-pressed', isCur ? 'true' : 'false');
                  sb.classList.toggle('active', isCur);
                }
                rateBtn.hidden = !rateFallback && matched;
                syncCustomIndicator();
              }
              for (var sbi = 0; sbi < SPEED_OPTS.length; sbi++) {
                (function(targetRate){
                  var b = document.createElement('button');
                  b.type = 'button';
                  b.setAttribute('data-pharos-player-btn', '1');
                  b.setAttribute('data-pharos-rate-opt', String(targetRate));
                  b.setAttribute('aria-pressed', targetRate === 1 ? 'true' : 'false');
                  b.textContent = targetRate + '\\u00d7';
                  b.addEventListener('click', function(){
                    var start = parseRateText();
                    if (Math.abs(start - targetRate) < 0.01) { syncRateUi(); return; }
                    var hit = false;
                    for (var step = 0; step < 8; step++) {
                      rateBtn.click();
                      var next = parseRateText();
                      if (Math.abs(next - targetRate) < 0.01) { hit = true; break; }
                      if (Math.abs(next - start) < 0.01) break;
                    }
                    if (!hit) {
                      rateFallback = true;
                      b.disabled = true;
                      b.setAttribute('title', targetRate + '\\u00d7 not supported by this player');
                    }
                    syncRateUi();
                  });
                  speedBtns.push(b);
                  speedGrid.appendChild(b);
                })(SPEED_OPTS[sbi]);
              }
              rateBtn.setAttribute('data-pharos-rate-native', '1');
              rateBtn.setAttribute('data-pharos-player-btn', '1');
              speedRow.appendChild(speedHead);
              speedRow.appendChild(speedGrid);
              speedRow.appendChild(rateBtn);
              drawer.insertBefore(speedRow, drawer.firstChild);
              syncRateUi();
              if (typeof MutationObserver !== 'undefined') {
                try {
                  var rateMo = new MutationObserver(syncRateUi);
                  rateMo.observe(rateBtn, { childList: true, characterData: true, subtree: true });
                } catch (e) {}
              }
            }

            if (tb && tb.parentNode !== drawer) drawer.appendChild(tb);
            if (meta && meta.parentNode !== drawer) drawer.appendChild(meta);

            var optBtn = ctrl.querySelector('[data-pharos-player-slot="options"]');
            if (!optBtn) {
              optBtn = document.createElement('button');
              optBtn.type = 'button';
              optBtn.setAttribute('data-pharos-player-slot', 'options');
              optBtn.setAttribute('aria-expanded', drawer.hidden ? 'false' : 'true');
              optBtn.setAttribute('aria-controls', drawer.id);
              optBtn.setAttribute('aria-label', 'Player settings');
              optBtn.setAttribute('title', 'Speed & display settings');
              optBtn.appendChild(makePlayerIcon('sliders'));
              ctrl.appendChild(optBtn);
            } else {
              optBtn.setAttribute('aria-controls', drawer.id);
            }
            if (drawer.parentNode !== ctrl || optBtn.nextSibling !== drawer) {
              ctrl.insertBefore(drawer, optBtn.nextSibling);
            }
            optBtnRef = optBtn;
            syncCustomIndicator();

            function closeDrawer(restoreFocus){
              if (drawer.hidden) return;
              drawer.hidden = true;
              optBtn.setAttribute('aria-expanded', 'false');
              if (restoreFocus && typeof optBtn.focus === 'function') {
                try { optBtn.focus(); } catch (e) {}
              }
            }
            function onMenuKeydown(ev){
              if (!ev) return;
              var k = ev.key || '';
              if (ev.code === 'Space' || k === ' ' || k === 'ArrowLeft' || k === 'ArrowRight' || /^[1-9]$/.test(k)) {
                ev.stopPropagation();
              } else if (k === 'Escape' && !drawer.hidden) {
                ev.preventDefault();
                ev.stopPropagation();
                closeDrawer(true);
              }
            }
            if (!optBtn.__pharosOptionsBound) {
              optBtn.__pharosOptionsBound = true;
              drawer.addEventListener('keydown', onMenuKeydown);
              optBtn.addEventListener('keydown', onMenuKeydown);
              optBtn.addEventListener('click', function(){
                drawer.hidden = !drawer.hidden;
                optBtn.setAttribute('aria-expanded', drawer.hidden ? 'false' : 'true');
              });
              document.addEventListener('click', function(ev){
                if (drawer.hidden || !ev || !ev.target) return;
                var path = ev.composedPath ? ev.composedPath() : null;
                if (drawer.contains(ev.target) || optBtn.contains(ev.target) || (path && (path.indexOf(drawer) !== -1 || path.indexOf(optBtn) !== -1))) return;
                closeDrawer(false);
              });
            }
          }

          formatChapters();
          if (scenes && typeof MutationObserver !== 'undefined') {
            try {
              var chMo = new MutationObserver(formatChapters);
              chMo.observe(scenes, { childList: true, attributes: true, subtree: true, attributeFilter: ['class'] });
            } catch (e) {}
          }
        })(candidates[ci]);
      }
    })();

    // 3. Compact, single-line-aligned reference & citation strips (auto-retrofits button-only rows without altering prose or hidden containers)
    (function enhanceCitationRows(){
      if (!document.querySelectorAll) return;
      var INTERACTIVE_DESC_SEL = 'button,a,input,select,textarea,summary,label,[role],[tabindex],[contenteditable],[data-file-id],[data-item-id],[data-tip],[data-explain]';
      var explicitRefs = document.querySelectorAll('.refs > button[data-file-id], .refs > button[data-item-id]');
      for (var ri = 0; ri < explicitRefs.length; ri++) {
        var rb = explicitRefs[ri];
        if (!rb.getAttribute('title')) {
          var rt = String(rb.textContent || '').replace(/\\s+/g, ' ').trim();
          if (rt) rb.setAttribute('title', rt);
        }
      }
      var blocks = document.querySelectorAll('p, div');
      for (var pi = 0; pi < blocks.length; pi++) {
        var el = blocks[pi];
        if (!el || el.getAttribute('data-pharos-ref-row') === '1') continue;
        if (el.hidden || (el.style && el.style.display === 'none')) continue;
        if (el.classList && el.classList.contains('refs')) continue;
        if (el.closest && el.closest('[data-pharos-player-skinned],.pharos-mo,.video-brief,table,pre,code')) continue;
        var directBtns = [];
        var seenBtn = false;
        var labelNode = null;
        var labelCount = 0;
        var ok = true;
        var nodes = el.childNodes || [];
        for (var ni = 0; ni < nodes.length; ni++) {
          var n = nodes[ni];
          if (n.nodeType === 1) {
            var tag = n.tagName ? n.tagName.toUpperCase() : '';
            if (tag === 'BUTTON' && (n.hasAttribute('data-file-id') || n.hasAttribute('data-item-id'))) {
              seenBtn = true;
              directBtns.push(n);
            } else if (
              !seenBtn &&
              labelCount === 0 &&
              (tag === 'SPAN' || tag === 'STRONG' || tag === 'B' || tag === 'EM') &&
              !n.hasAttribute('role') &&
              !n.hasAttribute('tabindex') &&
              !n.hasAttribute('contenteditable') &&
              !n.hasAttribute('data-tip') &&
              !n.hasAttribute('data-explain') &&
              !n.querySelector(INTERACTIVE_DESC_SEL)
            ) {
              var lt = String(n.textContent || '').replace(/\\s+/g, ' ').trim();
              if (lt && lt.length <= 20 && !/[.!?]$/.test(lt)) {
                labelCount++;
                labelNode = n;
              } else {
                ok = false;
                break;
              }
            } else {
              ok = false;
              break;
            }
          } else if (n.nodeType === 3) {
            var txt = String(n.nodeValue || '').trim();
            if (!txt) continue;
            if (/^[\\u00b7\\u2022,|/;:-]+$/.test(txt)) continue;
            if (!seenBtn && labelCount === 0 && txt.length <= 20 && /:$/.test(txt)) {
              labelCount++;
              continue;
            }
            ok = false;
            break;
          }
        }
        if (ok && directBtns.length >= 2) {
          el.setAttribute('data-pharos-ref-row', '1');
          if (labelNode) labelNode.setAttribute('data-pharos-ref-label', '1');
          for (var bi2 = 0; bi2 < directBtns.length; bi2++) {
            var cb = directBtns[bi2];
            if (!cb.getAttribute('title')) {
              var ct = String(cb.textContent || '').replace(/\\s+/g, ' ').trim();
              if (ct) cb.setAttribute('title', ct);
            }
          }
        }
      }
    })();

    // 4. Declarative <figure data-pharos-motion> kinetic players
    var shells = document.querySelectorAll('[data-pharos-mo="1"]');
    for (var si = 0; si < shells.length; si++) {
      (function(shell){
        if (shell.__pharosMoWired) return;
        shell.__pharosMoWired = true;
        var scenes = [].slice.call(shell.querySelectorAll('[data-mo-scene]'));
        if (!scenes.length) return;
        var stage = shell.querySelector('[data-mo-stage="1"]');
        var chapters = [].slice.call(shell.querySelectorAll('[data-mo-jump]'));
        var counter = shell.querySelector('[data-mo-counter="1"]');
        var timeEl = shell.querySelector('[data-mo-time="1"]');
        var progressEl = shell.querySelector('[data-mo-progress="1"]');
        var toggleBtn = shell.querySelector('[data-mo-toggle="1"]');
        var prevBtn = shell.querySelector('[data-mo-prev="1"]');
        var nextBtn = shell.querySelector('[data-mo-next="1"]');
        var restartBtn = shell.querySelector('[data-mo-restart="1"]');
        var menuBtn = shell.querySelector('[data-mo-menu-btn="1"]');
        var menuEl = shell.querySelector('[data-mo-menu="1"]');
        var rateBtns = [].slice.call(shell.querySelectorAll('[data-mo-rate]'));
        var audioEl = shell.querySelector('[data-mo-audio="1"]');
        var loop = shell.getAttribute('data-mo-loop') === '1';
        var autoplay = shell.getAttribute('data-mo-autoplay') === '1' && !reducedMotion;
        var playbackRate = 1;

        var starts = [];
        var durs = [];
        var total = 0;
        for (var i = 0; i < scenes.length; i++) {
          var st = Math.max(0, parseFloat(scenes[i].getAttribute('data-mo-start') || String(total)) || 0);
          var du = Math.max(1, parseFloat(scenes[i].getAttribute('data-mo-duration') || '5') || 5);
          starts.push(st);
          durs.push(du);
          total = Math.max(total, st + du);
        }
        if (total <= 0) total = scenes.length * 5;

        var curIdx = 0;
        var elapsed = 0;
        var playing = false;
        var timer = null;
        var lastTick = 0;
        var audioFinished = false;
        var playSeq = 0;

        function indexForTime(t){
          var idx = 0;
          for (var i = 0; i < starts.length; i++) {
            if (t + 0.05 >= starts[i]) idx = i;
          }
          return idx;
        }
        function renderState(t, forceIdx){
          var clamped = Math.max(0, Math.min(total, t));
          elapsed = clamped;
          var idx = typeof forceIdx === 'number' ? forceIdx : indexForTime(clamped);
          var changed = idx !== curIdx;
          curIdx = idx;
          for (var i = 0; i < scenes.length; i++) {
            if (i === idx) scenes[i].setAttribute('data-mo-active', '1');
            else scenes[i].removeAttribute('data-mo-active');
          }
          for (var j = 0; j < chapters.length; j++) {
            if (j === idx) chapters[j].setAttribute('aria-current', 'step');
            else chapters[j].removeAttribute('aria-current');
          }
          if (counter) {
            var n = String(idx + 1);
            var tot = String(scenes.length);
            counter.textContent = (n.length < 2 ? '0' + n : n) + ' / ' + (tot.length < 2 ? '0' + tot : tot);
          }
          if (timeEl) timeEl.textContent = fmtMoClock(clamped) + ' / ' + fmtMoClock(total);
          if (progressEl) {
            var pct = total > 0 ? Math.min(100, Math.max(0, (clamped / total) * 100)) : 0;
            progressEl.style.width = pct.toFixed(1) + '%';
          }
          if (changed && typeof scheduleLayout === 'function') scheduleLayout(40, true);
        }
        function setPlayUi(isOn){
          playing = isOn;
          if (toggleBtn) {
            if (!toggleBtn.querySelector('svg')) toggleBtn.textContent = isOn ? 'Pause' : 'Play';
            toggleBtn.setAttribute('data-mo-playing', isOn ? '1' : '0');
            toggleBtn.setAttribute('aria-label', isOn ? 'Pause motion brief' : 'Play motion brief');
            toggleBtn.setAttribute('title', isOn ? 'Pause (Space)' : 'Play (Space)');
          }
        }
        function setPlaybackRate(nextRate){
          var r = Number(nextRate);
          if (!isFinite(r) || r <= 0) r = 1;
          playbackRate = r;
          if (audioEl) {
            try { audioEl.playbackRate = r; } catch (e) {}
          }
          for (var ri = 0; ri < rateBtns.length; ri++) {
            var rv = parseFloat(rateBtns[ri].getAttribute('data-mo-rate') || '1');
            rateBtns[ri].setAttribute('aria-pressed', Math.abs(rv - r) < 0.01 ? 'true' : 'false');
          }
          if (menuBtn) {
            if (Math.abs(r - 1) > 0.01) menuBtn.setAttribute('data-mo-has-custom', '1');
            else menuBtn.removeAttribute('data-mo-has-custom');
          }
        }
        function isPastAudio(sec){
          return Boolean(
            audioEl &&
            typeof audioEl.duration === 'number' &&
            isFinite(audioEl.duration) &&
            audioEl.duration > 0 &&
            sec >= audioEl.duration - 0.05
          );
        }
        function stopTimer(){
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
          }
        }
        function pause(syncAudio){
          playSeq += 1;
          stopTimer();
          setPlayUi(false);
          if (syncAudio && audioEl) {
            try { audioEl.pause(); } catch (e) {}
          }
        }
        function startTimer(){
          stopTimer();
          lastTick = Date.now();
          timer = setInterval(function(){
            if (!playing) { stopTimer(); return; }
            var nextT;
            if (audioEl && !audioFinished) {
              if (audioEl.ended) {
                audioFinished = true;
                lastTick = Date.now();
                nextT = elapsed;
              } else {
                // Keep visual clock strictly locked to narration until narration ends; never advance while audio is paused.
                if (audioEl.paused) return;
                nextT = typeof audioEl.currentTime === 'number' && !isNaN(audioEl.currentTime) ? audioEl.currentTime : elapsed;
              }
            } else {
              var now = Date.now();
              var dt = Math.min(0.5, Math.max(0, (now - lastTick) / 1000)) * playbackRate;
              lastTick = now;
              nextT = elapsed + dt;
            }
            if (nextT >= total) {
              if (loop) {
                jumpTo(0, true);
              } else {
                renderState(total, scenes.length - 1);
                pause(true);
              }
              return;
            }
            renderState(nextT);
          }, 100);
        }
        function play(){
          if (elapsed >= total - 0.05) {
            audioFinished = false;
            renderState(0, 0);
            if (audioEl) { try { audioEl.currentTime = 0; } catch (e) {} }
          } else if (isPastAudio(elapsed)) {
            audioFinished = true;
            try { audioEl.pause(); } catch (e) {}
          }
          var mySeq = ++playSeq;
          setPlayUi(true);
          if (audioEl && !audioFinished) {
            try {
              var pr = audioEl.play();
              if (pr && typeof pr.then === 'function') {
                pr.then(function(){
                  if (mySeq !== playSeq || !playing) return;
                  startTimer();
                }, function(){
                  // Never advance the visual clock silently out of sync when narration playback is rejected.
                  if (mySeq !== playSeq) return;
                  pause(false);
                });
                return;
              }
            } catch (e) {
              pause(false);
              return;
            }
          }
          startTimer();
        }
        function jumpTo(idx, keepPlaying){
          var target = Math.max(0, Math.min(scenes.length - 1, idx));
          var sec = starts[target] || 0;
          var shouldPlay = Boolean(keepPlaying || playing);
          var pastAudio = isPastAudio(sec);
          audioFinished = pastAudio;
          renderState(sec, target);
          if (audioEl) {
            if (pastAudio) {
              try { audioEl.pause(); } catch (e) {}
              try { audioEl.currentTime = audioEl.duration; } catch (e) {}
            } else {
              try { audioEl.currentTime = sec; } catch (e) {}
            }
          }
          if (shouldPlay) {
            play();
          }
        }

        if (toggleBtn) toggleBtn.addEventListener('click', function(){ if (playing) pause(true); else play(); });
        if (prevBtn) prevBtn.addEventListener('click', function(){ jumpTo(curIdx - 1, false); });
        if (nextBtn) nextBtn.addEventListener('click', function(){ jumpTo(curIdx + 1, false); });
        if (restartBtn) restartBtn.addEventListener('click', function(){ jumpTo(0, true); });
        if (menuBtn && menuEl) {
          if (!menuEl.id) {
            var mid = 1;
            while (document.getElementById('pharos-mo-menu-' + mid)) mid++;
            menuEl.id = 'pharos-mo-menu-' + mid;
          }
          menuBtn.setAttribute('aria-controls', menuEl.id);
          function closeMoMenu(restoreFocus){
            if (menuEl.hidden) return;
            menuEl.hidden = true;
            menuBtn.setAttribute('aria-expanded', 'false');
            if (restoreFocus && typeof menuBtn.focus === 'function') {
              try { menuBtn.focus(); } catch (e) {}
            }
          }
          menuBtn.addEventListener('click', function(){
            menuEl.hidden = !menuEl.hidden;
            menuBtn.setAttribute('aria-expanded', menuEl.hidden ? 'false' : 'true');
          });
          var onMoMenuKey = function(ev){
            if (ev && ev.key === 'Escape' && !menuEl.hidden) {
              ev.preventDefault();
              ev.stopPropagation();
              closeMoMenu(true);
            }
          };
          menuBtn.addEventListener('keydown', onMoMenuKey);
          menuEl.addEventListener('keydown', onMoMenuKey);
          document.addEventListener('click', function(ev){
            if (menuEl.hidden || !ev || !ev.target) return;
            var path = ev.composedPath ? ev.composedPath() : null;
            if (menuEl.contains(ev.target) || menuBtn.contains(ev.target) || (path && (path.indexOf(menuEl) !== -1 || path.indexOf(menuBtn) !== -1))) return;
            closeMoMenu(false);
          });
          for (var rbi = 0; rbi < rateBtns.length; rbi++) {
            (function(btn){
              btn.addEventListener('click', function(){
                setPlaybackRate(parseFloat(btn.getAttribute('data-mo-rate') || '1'));
                closeMoMenu(true);
              });
            })(rateBtns[rbi]);
          }
        }
        for (var ci = 0; ci < chapters.length; ci++) {
          (function(idx){
            chapters[idx].addEventListener('click', function(){ jumpTo(idx, false); });
          })(ci);
        }
        if (stage) {
          stage.addEventListener('keydown', function(ev){
            // Never intercept Enter/Space/arrows from nested interactive controls (e.g. [data-file-id] buttons).
            if (!ev || ev.target !== stage) return;
            if (ev.key === ' ' || ev.key === 'Enter') {
              ev.preventDefault();
              if (playing) pause(true); else play();
            } else if (ev.key === 'ArrowRight') {
              ev.preventDefault();
              jumpTo(curIdx + 1, false);
            } else if (ev.key === 'ArrowLeft') {
              ev.preventDefault();
              jumpTo(curIdx - 1, false);
            }
          });
        }
        if (audioEl) {
          audioEl.addEventListener('loadedmetadata', function(){
            if (isPastAudio(elapsed)) {
              audioFinished = true;
              lastTick = Date.now();
              // Invalidate any pending audioEl.play() promise before pausing so AbortError does not halt visuals.
              playSeq += 1;
              try { audioEl.pause(); } catch (e) {}
              if (playing && timer === null) startTimer();
            }
          });
          audioEl.addEventListener('ended', function(){
            audioFinished = true;
            lastTick = Date.now();
            if (typeof audioEl.currentTime === 'number' && isFinite(audioEl.currentTime) && audioEl.currentTime > elapsed) {
              renderState(audioEl.currentTime);
            }
            if (!playing) return;
            // If narration ended before the final visual scene, let the visual timer finish remaining scenes smoothly.
            if (elapsed >= total - 0.05) {
              if (loop) { jumpTo(0, true); } else { renderState(total, scenes.length - 1); pause(false); }
            }
          });
        }
        document.addEventListener('visibilitychange', function(){
          if (document.hidden && playing) pause(true);
        });
        renderState(0, 0);
        if (autoplay) play();
      })(shells[si]);
    }
  }`;

const PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT = `<script ${PHAROS_MEDIA_RUNTIME_MARKER}>
(function(){
${PHAROS_MEDIA_RUNTIME_BODY}
  window.addEventListener('load', wireVideoAndMotion);
  if (document.readyState === 'complete') wireVideoAndMotion();
  wireVideoAndMotion();
})();
</script>`;

const PHAROS_BRIDGE_SCRIPT = `<script ${PHAROS_BRIDGE_MARKER}>
(function(){
  if (window.__pharosBridgeReady) return;
  window.__pharosBridgeReady = true;
  var lastClickAt = 0;
  var sectionsTimer = null;
  var FIELD_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
  var MAX_FIELDS = 100;
  var MAX_FIELD_LEN = 4000;
  var fieldsTimer = null;
  var pendingFields = {};
  var pendingFieldCount = 0;
  var applyingFields = false;
  var fieldsRequested = false;
  var layoutTimer = null;
  function measureContentHeight(){
    var body = document.body;
    if (!body) return document.documentElement.scrollHeight || 0;
    var bodyScroll = body.scrollHeight || 0;
    var bodyOffset = body.offsetHeight || 0;
    var maxBottom = 0;
    try {
      var bodyRect = body.getBoundingClientRect ? body.getBoundingClientRect() : null;
      var style = window.getComputedStyle ? window.getComputedStyle(body) : null;
      var padBottom = style ? (parseFloat(style.paddingBottom) || 0) : 0;
      var marginBottom = style ? (parseFloat(style.marginBottom) || 0) : 0;
      if (bodyRect && bodyRect.height > 0) {
        maxBottom = Math.ceil(bodyRect.height + marginBottom);
      }
      var kids = body.children || [];
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (!k || !k.getBoundingClientRect) continue;
        var tag = k.tagName ? k.tagName.toUpperCase() : '';
        if (tag === 'SCRIPT' || tag === 'STYLE') continue;
        var r = k.getBoundingClientRect();
        if (r.height > 0 || r.width > 0) {
          var b = Math.ceil(r.bottom + (window.scrollY || 0) + padBottom + marginBottom);
          if (b > maxBottom) maxBottom = b;
        }
      }
    } catch (e) {}
    // Prefer body content bounds over documentElement.scrollHeight so collapsing <details> can shrink cleanly.
    var measured = Math.max(bodyScroll, bodyOffset, maxBottom);
    if (measured > 0) return measured;
    return document.documentElement.scrollHeight || 0;
  }
  function sendHeight(userAction){
    try {
      var h = measureContentHeight();
      if (h > 0) {
        var payload = { type: 'pharos:height', height: h };
        if (userAction === true) payload.userAction = true;
        window.parent.postMessage(payload, '*');
      }
    } catch (e) {}
  }
  function getFieldKind(el){
    if (!el || el.nodeType !== 1 || !el.tagName) return null;
    var tag = el.tagName.toUpperCase();
    if (tag === 'TEXTAREA') return 'text';
    if (tag === 'SELECT') return 'select';
    if (tag === 'INPUT') {
      var t = String(el.getAttribute('type') || el.type || 'text').toLowerCase();
      if (t === 'text' || t === 'date' || t === 'checkbox' || t === 'radio') return t;
    }
    return null;
  }
  function getFieldKey(el){
    if (!el || !el.getAttribute) return null;
    var k = el.getAttribute('data-field');
    if (typeof k !== 'string' || !FIELD_KEY_RE.test(k)) return null;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return null;
    return k;
  }
  function isWithinFieldLimit(key){
    if (!document.querySelectorAll) return false;
    var nodes = document.querySelectorAll('[data-field]');
    var seen = {};
    var count = 0;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!getFieldKind(n)) continue;
      var k = getFieldKey(n);
      if (!k) continue;
      if (!Object.prototype.hasOwnProperty.call(seen, k)) {
        seen[k] = true;
        count++;
      }
      if (k === key) return count <= MAX_FIELDS;
      if (count >= MAX_FIELDS) return false;
    }
    return false;
  }
  function flushFields(){
    if (fieldsTimer) {
      clearTimeout(fieldsTimer);
      fieldsTimer = null;
    }
    if (pendingFieldCount === 0) return;
    var payload = pendingFields;
    pendingFields = {};
    pendingFieldCount = 0;
    try {
      window.parent.postMessage({ type: 'pharos:fields', values: payload }, '*');
    } catch (e) {}
  }
  function requestFields(){
    if (fieldsRequested) return;
    fieldsRequested = true;
    try {
      window.parent.postMessage({ type: 'pharos:fields-request' }, '*');
    } catch (e) {}
  }
  function applyFields(values){
    if (!values || typeof values !== 'object' || !document.querySelectorAll) return;
    applyingFields = true;
    try {
      var nodes = document.querySelectorAll('[data-field]');
      var changedAny = false;
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var kind = getFieldKind(el);
        if (!kind) continue;
        var key = getFieldKey(el);
        if (!key || !Object.prototype.hasOwnProperty.call(values, key)) continue;
        var val = values[key];
        var elChanged = false;
        if (kind === 'checkbox') {
          if (typeof val === 'boolean') touchedKeys[key] = true;
          if (typeof val === 'boolean' && el.checked !== val) {
            el.checked = val;
            elChanged = true;
          }
        } else if (kind === 'radio') {
          if (typeof val === 'string') {
            var shouldCheck = el.value === val;
            if (el.checked !== shouldCheck) {
              el.checked = shouldCheck;
              elChanged = true;
            }
          }
        } else if (typeof val === 'string') {
          var nextVal = val.slice(0, MAX_FIELD_LEN);
          if (el.value !== nextVal) {
            el.value = nextVal;
            elChanged = true;
          }
        }
        if (elChanged) {
          changedAny = true;
          try {
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } catch (e) {}
        }
      }
      if (changedAny) sendHeight();
    } finally {
      applyingFields = false;
    }
    scheduleSections(60);
  }
  function onFieldEvent(ev){
    if (applyingFields || !ev) return;
    var el = ev.target;
    var kind = getFieldKind(el);
    if (!kind) return;
    var key = getFieldKey(el);
    if (!key) return;
    var isImmediate = kind === 'checkbox' || kind === 'radio' || kind === 'select';
    if (ev.type === 'input' && isImmediate) return;
    if (!isWithinFieldLimit(key)) return;
    var val;
    if (kind === 'checkbox') {
      val = Boolean(el.checked);
    } else if (kind === 'radio') {
      if (!el.checked) return;
      val = String(el.value || '').slice(0, MAX_FIELD_LEN);
    } else {
      val = String(el.value || '').slice(0, MAX_FIELD_LEN);
    }
    if (!Object.prototype.hasOwnProperty.call(pendingFields, key)) {
      if (pendingFieldCount >= MAX_FIELDS) return;
      pendingFieldCount++;
    }
    pendingFields[key] = val;
    if (isImmediate) {
      flushFields();
    } else {
      try {
        window.parent.postMessage({ type: 'pharos:fields-dirty', dirty: true }, '*');
      } catch (e) {}
      if (fieldsTimer) clearTimeout(fieldsTimer);
      fieldsTimer = setTimeout(flushFields, 600);
    }
  }
  function isHiddenEl(el){
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return true;
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return true;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return true;
      if (typeof window.getComputedStyle === 'function') {
        try {
          var cs = window.getComputedStyle(cur);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
        } catch (e) {}
      }
      cur = cur.parentElement;
    }
    return false;
  }
  function collectFromNodes(nodes, fromAttr){
    var list = [];
    var scrollY = window.scrollY || window.pageYOffset || 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el) continue;
      if (el.closest && el.closest('nav')) continue;
      if (isHiddenEl(el)) continue;
      var rawTitle;
      if (fromAttr) {
        rawTitle = el.getAttribute('data-section');
      } else if (el.querySelector && el.querySelector('[data-pharos-change-badge]')) {
        var clone = el.cloneNode(true);
        var bs = clone.querySelectorAll('[data-pharos-change-badge]');
        for (var b = 0; b < bs.length; b++) {
          if (bs[b].parentNode) bs[b].parentNode.removeChild(bs[b]);
        }
        rawTitle = clone.textContent;
      } else {
        rawTitle = el.textContent;
      }
      var title = String(rawTitle || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      if (!title) continue;
      var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { top: 0 };
      var top = Math.round((rect.top || 0) + scrollY);
      if (!isFinite(top)) continue;
      list.push({ title: title, top: top, node: el });
      if (list.length >= 50) break;
    }
    return list;
  }
  function collectSectionNodes(){
    if (!document.querySelectorAll) return { list: [], contain: true };
    var sections = collectFromNodes(document.querySelectorAll('[data-section]'), true);
    if (sections.length > 0) return { list: sections, contain: true };
    return { list: collectFromNodes(document.querySelectorAll('h2'), false), contain: false };
  }
  // Fill-in progress: keys with a saved or entered value (a checkbox left unticked on purpose counts once touched)
  var touchedKeys = {};
  function isInClosedDetails(el){
    var cur = el.parentElement;
    var child = el;
    while (cur && cur.nodeType === 1) {
      if (cur.tagName && cur.tagName.toUpperCase() === 'DETAILS' && !cur.open && !cur.hasAttribute('open')) {
        var inSummary = child && child.tagName && child.tagName.toUpperCase() === 'SUMMARY';
        if (!inSummary) return true;
      }
      child = cur;
      cur = cur.parentElement;
    }
    return false;
  }
  function isSkippedField(el){
    if (el.disabled) return true;
    if (el.closest && el.closest('fieldset[disabled]')) return true;
    if (el.closest && el.closest('nav')) return true;
    if (isInClosedDetails(el)) return true;
    return isHiddenEl(el);
  }
  // One entry per data-field name (a radio group counts once), in page order, within the save limit;
  // a field that is hidden or disabled right now is left out, so a skipped follow-up never counts.
  function collectCountedFields(){
    var out = [];
    if (!document.querySelectorAll) return out;
    var nodes = document.querySelectorAll('[data-field]');
    var byKey = {};
    var order = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var kind = getFieldKind(n);
      if (!kind) continue;
      var k = getFieldKey(n);
      if (!k) continue;
      if (!Object.prototype.hasOwnProperty.call(byKey, k)) {
        if (order.length >= MAX_FIELDS) continue;
        byKey[k] = { key: k, kind: kind, els: [] };
        order.push(k);
      }
      byKey[k].els.push(n);
    }
    for (var j = 0; j < order.length; j++) {
      var entry = byKey[order[j]];
      var first = null;
      var answered = false;
      for (var m = 0; m < entry.els.length; m++) {
        var el = entry.els[m];
        if (!first && !isSkippedField(el)) first = el;
        var ek = getFieldKind(el);
        if (ek === 'radio') {
          if (el.checked) answered = true;
        } else if (ek === 'checkbox') {
          if (el.checked || touchedKeys[entry.key] === true) answered = true;
        } else if (String(el.value || '').trim() !== '') {
          answered = true;
        }
      }
      if (!first) continue;
      out.push({ key: entry.key, el: first, answered: answered });
    }
    return out;
  }
  function sectionIndexFor(el, sec){
    var found = -1;
    for (var i = 0; i < sec.list.length; i++) {
      var node = sec.list[i].node;
      if (sec.contain) {
        if (node === el || (node.contains && node.contains(el))) found = i;
      } else if (node.compareDocumentPosition && (node.compareDocumentPosition(el) & 4)) {
        found = i;
      }
    }
    return found;
  }
  function isStaticHiddenEl(el){
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return true;
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return true;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function buildDomSectionKey(title, seen){
    var base = String(title || '').toLowerCase().replace(/\\s+/g, ' ').trim();
    var occ = (seen[base] || 0) + 1;
    seen[base] = occ;
    return occ === 1 ? base : (base + '#' + occ);
  }
  function computeStaticSectionKeys(sec){
    var byKey = {};
    var keyByVisibleIndex = [];
    var visibleIndexByNode = [];
    for (var vi = 0; vi < sec.list.length; vi++) {
      visibleIndexByNode.push({ node: sec.list[vi].node, idx: vi });
      keyByVisibleIndex.push('');
    }
    var staticRawNodes = document.querySelectorAll
      ? (sec.contain ? document.querySelectorAll('[data-section]') : document.querySelectorAll('h2'))
      : [];
    var staticSeenTitles = {};
    var staticCount = 0;
    for (var sn = 0; sn < staticRawNodes.length && staticCount < 50; sn++) {
      var sNode = staticRawNodes[sn];
      if (!sNode || (sNode.closest && sNode.closest('nav')) || isStaticHiddenEl(sNode)) continue;
      var sRawTitle;
      if (sec.contain) {
        sRawTitle = sNode.getAttribute('data-section');
      } else if (sNode.querySelector && sNode.querySelector('[data-pharos-change-badge]')) {
        var sClone = sNode.cloneNode(true);
        var sBadges = sClone.querySelectorAll('[data-pharos-change-badge]');
        for (var sb = 0; sb < sBadges.length; sb++) {
          if (sBadges[sb].parentNode) sBadges[sb].parentNode.removeChild(sBadges[sb]);
        }
        sRawTitle = sClone.textContent;
      } else {
        sRawTitle = sNode.textContent;
      }
      var sTitle = String(sRawTitle || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      if (!sTitle) continue;
      staticCount++;
      var staticKey = buildDomSectionKey(sTitle, staticSeenTitles);
      for (var vk = 0; vk < visibleIndexByNode.length; vk++) {
        if (visibleIndexByNode[vk].node === sNode) {
          var vIdx = visibleIndexByNode[vk].idx;
          byKey[staticKey] = vIdx;
          keyByVisibleIndex[vIdx] = staticKey;
          break;
        }
      }
    }
    return { byKey: byKey, keyByVisibleIndex: keyByVisibleIndex };
  }
  function collectSections(){
    var sec = collectSectionNodes();
    var staticKeys = computeStaticSectionKeys(sec);
    var fields = collectCountedFields();
    var counts = [];
    for (var i = 0; i < sec.list.length; i++) counts.push({ total: 0, answered: 0, open: null });
    var keys = [];
    var answeredAll = 0;
    for (var j = 0; j < fields.length; j++) {
      var f = fields[j];
      keys.push(f.key);
      if (f.answered) answeredAll++;
      var idx = sectionIndexFor(f.el, sec);
      if (idx < 0) continue;
      counts[idx].total++;
      if (f.answered) counts[idx].answered++;
      else if (!counts[idx].open) counts[idx].open = f;
    }
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var sections = [];
    for (var s = 0; s < sec.list.length; s++) {
      var item = { title: sec.list[s].title, top: sec.list[s].top };
      var c = counts[s];
      if (c.total > 0) {
        item.fields = { total: c.total, answered: c.answered };
        if (c.open) {
          var r = c.open.el.getBoundingClientRect ? c.open.el.getBoundingClientRect() : { top: 0 };
          var openTop = Math.round((r.top || 0) + scrollY);
          if (isFinite(openTop)) {
            item.fields.openTop = openTop;
            item.fields.openKey = c.open.key;
          }
        }
      }
      sections.push(item);
    }
    var msg = { type: 'pharos:sections', sections: sections };
    if (sections.length > 0) {
      var visSeen = {};
      var hasStaticDivergence = false;
      for (var sk = 0; sk < sections.length; sk++) {
        var visKey = buildDomSectionKey(sections[sk].title, visSeen);
        if (staticKeys.keyByVisibleIndex[sk] !== visKey) {
          hasStaticDivergence = true;
          break;
        }
      }
      if (hasStaticDivergence) msg.sectionKeys = staticKeys.keyByVisibleIndex;
    }
    if (fields.length > 0) msg.fields = { total: fields.length, answered: answeredAll, keys: keys };
    return msg;
  }
  function sendChangeTargets(){
    if (!changeTargetNodes || changeTargetNodes.length === 0) return;
    var targets = [];
    for (var i = 0; i < changeTargetNodes.length; i++) {
      var item = changeTargetNodes[i];
      if (!item || !item.el) continue;
      targets.push({
        key: item.key,
        label: item.label,
        kind: item.kind,
        sectionIndex: item.sectionIndex,
        top: getElementTop(item.el)
      });
    }
    try {
      window.parent.postMessage({ type: 'pharos:change-targets', targets: targets }, '*');
    } catch (e) {}
  }
  function sendSections(){
    try {
      window.parent.postMessage(collectSections(), '*');
    } catch (e) {}
    sendChangeTargets();
  }
  var outlineTimer = null;
  var outlined = null;
  function clearOutline(){
    if (outlineTimer) {
      clearTimeout(outlineTimer);
      outlineTimer = null;
    }
    if (outlined) {
      outlined.el.style.outline = outlined.outline;
      outlined.el.style.outlineOffset = outlined.offset;
      outlined = null;
    }
  }
  // Briefly outline the first field with this name that is shown now (asked by the page, never by the report)
  function outlineField(key){
    if (typeof key !== 'string' || !FIELD_KEY_RE.test(key) || !document.querySelectorAll) return;
    var nodes = document.querySelectorAll('[data-field]');
    var target = null;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!getFieldKind(n) || getFieldKey(n) !== key || isSkippedField(n)) continue;
      target = n;
      break;
    }
    if (!target) return;
    var kind = getFieldKind(target);
    var box = target;
    if (kind === 'radio' || kind === 'checkbox') {
      var label = target.closest ? target.closest('label') : null;
      box = (label || target).parentElement || target;
    }
    clearOutline();
    outlined = { el: box, outline: box.style.outline, offset: box.style.outlineOffset };
    var dark = document.documentElement.classList.contains('dark');
    box.style.outline = '2px solid ' + (dark ? '#6d98f0' : '#1f4e9e');
    box.style.outlineOffset = '3px';
    outlineTimer = setTimeout(clearOutline, 2200);
  }
  // Visual revision diff highlights (driven strictly by parent via pharos:highlight-changes)
  var changePulseTimer = null;
  var changePulsedEl = null;
  var changeTargetNodes = [];
  var CHANGE_SPACING_TAGS = {
    BR: 1, TD: 1, TH: 1, DIV: 1, P: 1, LI: 1, DT: 1, DD: 1, TR: 1,
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, FIGCAPTION: 1, SUMMARY: 1
  };
  var CHANGE_LEAF_TAGS = { P: 1, H1: 1, H2: 1, H3: 1, H4: 1, DT: 1, DD: 1, SUMMARY: 1 };
  var CHANGE_HEADING_TAGS = { H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1 };
  function hashNormText(str){
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return str.length + '-' + (h >>> 0).toString(36);
  }
  function collectBlockTextParts(node, parts, skipNestedList){
    if (!node) return;
    if (node.nodeType === 3) {
      parts.push(node.nodeValue || '');
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = (node.tagName || '').toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG') return;
    if (node.hasAttribute && node.hasAttribute('data-pharos-change-badge')) return;
    if (skipNestedList && (tag === 'UL' || tag === 'OL')) return;
    if (isHiddenEl(node)) return;
    var isSpacer = !!CHANGE_SPACING_TAGS[tag];
    if (isSpacer) parts.push(' ');
    var children = node.childNodes;
    for (var i = 0; i < children.length; i++) {
      collectBlockTextParts(children[i], parts, skipNestedList);
    }
    if (isSpacer) parts.push(' ');
  }
  function blockNormText(el){
    var parts = [];
    var isLi = ((el.tagName || '').toUpperCase() === 'LI');
    var children = el.childNodes;
    for (var i = 0; i < children.length; i++) {
      collectBlockTextParts(children[i], parts, isLi);
    }
    return parts.join('').replace(/\\s+/g, ' ').trim();
  }
  function clearChangePulse(){
    if (changePulseTimer) {
      clearTimeout(changePulseTimer);
      changePulseTimer = null;
    }
    if (changePulsedEl) {
      changePulsedEl.removeAttribute('data-pharos-change-pulse');
      changePulsedEl = null;
    }
  }
  var changeBadgePairs = [];
  function removeChangeOverlay(){
    changeBadgePairs = [];
    if (!document.querySelectorAll) return;
    var overlays = document.querySelectorAll('[data-pharos-change-overlay]');
    for (var i = 0; i < overlays.length; i++) {
      if (overlays[i].parentNode) overlays[i].parentNode.removeChild(overlays[i]);
    }
  }
  function getOrCreateChangeOverlay(){
    if (!document.body) return null;
    var existing = document.querySelector ? document.querySelector('[data-pharos-change-overlay]') : null;
    if (existing) return existing;
    var overlay = document.createElement('div');
    overlay.setAttribute('data-pharos-change-overlay', '1');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.appendChild(overlay);
    return overlay;
  }
  function repositionChangeBadges(){
    if (!changeBadgePairs.length || !document.body) return;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var scrollX = window.scrollX || window.pageXOffset || 0;
    var bodyRect = document.body.getBoundingClientRect ? document.body.getBoundingClientRect() : { top: 0, left: 0 };
    var docW = (document.documentElement && document.documentElement.clientWidth) || window.innerWidth || 0;
    for (var i = 0; i < changeBadgePairs.length; i++) {
      var pair = changeBadgePairs[i];
      if (!pair || !pair.secNode || !pair.badge || !pair.secNode.getBoundingClientRect) continue;
      var rect = pair.secNode.getBoundingClientRect();
      var padTop = 0;
      try {
        if (!pair.isHeading && window.getComputedStyle) {
          padTop = parseFloat(window.getComputedStyle(pair.secNode).paddingTop || '0') || 0;
        }
      } catch (e) {}
      var secTop = rect.top - bodyRect.top + scrollY;
      var secRight = rect.right - bodyRect.left + scrollX;
      var badgeTop = pair.isHeading || padTop < 20 ? Math.max(2, Math.round(secTop - 18)) : Math.round(secTop + 3);
      var badgeRight = docW > 0 ? Math.max(4, Math.round(docW - secRight)) : 4;
      var topStr = badgeTop + 'px';
      var rightStr = badgeRight + 'px';
      if (pair.badge.style.top !== topStr) pair.badge.style.top = topStr;
      if (pair.badge.style.right !== rightStr) pair.badge.style.right = rightStr;
    }
  }
  function clearChangeHighlights(){
    clearChangePulse();
    changeTargetNodes = [];
    removeChangeOverlay();
    if (!document.querySelectorAll) return;
    var badges = document.querySelectorAll('[data-pharos-change-badge]');
    for (var b = 0; b < badges.length; b++) {
      if (badges[b].parentNode) badges[b].parentNode.removeChild(badges[b]);
    }
    var attrs = [
      'data-pharos-change',
      'data-pharos-change-section-only',
      'data-pharos-block-change',
      'data-pharos-change-inside',
      'data-pharos-change-pulse'
    ];
    for (var a = 0; a < attrs.length; a++) {
      var els = document.querySelectorAll('[' + attrs[a] + ']');
      for (var j = 0; j < els.length; j++) els[j].removeAttribute(attrs[a]);
    }
  }
  function markDetailsAncestors(el){
    var cur = el && el.parentElement;
    while (cur && cur.nodeType === 1) {
      if ((cur.tagName || '').toUpperCase() === 'DETAILS') {
        cur.setAttribute('data-pharos-change-inside', '1');
      }
      cur = cur.parentElement;
    }
  }
  function isKpiBox(el){
    return ((el.tagName || '').toUpperCase() === 'DIV') && el.classList && el.classList.contains('kpi');
  }
  function isInsideAtomicBlock(el, root){
    var cur = el.parentElement;
    while (cur && cur !== root && cur.nodeType === 1) {
      var t = (cur.tagName || '').toUpperCase();
      if (t === 'FIGURE' || t === 'TR' || t === 'PRE' || t === 'BLOCKQUOTE' || isKpiBox(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function isInsideLiOwnText(el, root){
    var cur = el.parentElement;
    while (cur && cur !== root && cur.nodeType === 1) {
      var t = (cur.tagName || '').toUpperCase();
      if (t === 'UL' || t === 'OL') return false;
      if (t === 'LI') return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function collectElementsBetween(startNode, stopNode, includeStart){
    var result = [];
    if (!document.body) return result;
    var all = document.body.querySelectorAll('*');
    var started = !startNode;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (stopNode && el === stopNode) break;
      if (!started) {
        if (el === startNode) {
          started = true;
          if (includeStart) result.push(el);
        }
        continue;
      }
      result.push(el);
    }
    return result;
  }
  function collectContainerOwnElements(secNode){
    var out = [];
    if (!secNode || !secNode.querySelectorAll) return out;
    var all = secNode.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest && el.closest('[data-section]') !== secNode) continue;
      out.push(el);
    }
    return out;
  }
  function collectOutsideSectionElements(sec){
    if (!document.body) return [];
    if (sec.list.length === 0) {
      return Array.prototype.slice.call(document.body.querySelectorAll('*'));
    }
    if (!sec.contain) {
      return collectElementsBetween(null, sec.list[0].node, false);
    }
    // Include ALL elements outside every container/heading section (leading intro, inter-section, and trailing)
    var all = document.body.querySelectorAll('*');
    var headingRanges = [];
    for (var s = 0; s < sec.list.length; s++) {
      var n = sec.list[s].node;
      if (n && CHANGE_HEADING_TAGS[(n.tagName || '').toUpperCase()]) {
        headingRanges.push({ start: n, end: sec.list[s + 1] ? sec.list[s + 1].node : null });
      }
    }
    var out = [];
    var activeHeadingRange = null;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (activeHeadingRange && activeHeadingRange.end && el === activeHeadingRange.end) {
        activeHeadingRange = null;
      }
      if (!activeHeadingRange) {
        for (var h = 0; h < headingRanges.length; h++) {
          if (headingRanges[h].start === el) {
            activeHeadingRange = headingRanges[h];
            break;
          }
        }
      }
      if (activeHeadingRange) continue;
      if (el.hasAttribute && el.hasAttribute('data-section')) continue;
      if (el.closest && el.closest('[data-section]')) continue;
      out.push(el);
    }
    return out;
  }
  function highlightMatchingBlocks(elements, rootBoundary, fpList, figIdxList, svgIdxList){
    var fpSet = {};
    for (var f = 0; f < (fpList || []).length; f++) fpSet[fpList[f]] = true;
    var figSet = {};
    for (var g = 0; g < (figIdxList || []).length; g++) figSet[figIdxList[g]] = true;
    var svgSet = {};
    for (var s = 0; s < (svgIdxList || []).length; s++) svgSet[svgIdxList[s]] = true;
    var hasFps = (fpList || []).length > 0;
    var hasFigs = (figIdxList || []).length > 0;
    var hasSvgs = (svgIdxList || []).length > 0;
    if (!hasFps && !hasFigs && !hasSvgs) return [];
    var matched = [];
    var figIdx = 0;
    var svgIdx = 0;
    var seenFpOcc = {};
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (!el || el.nodeType !== 1) continue;
      if (el.closest && el.closest('nav')) continue;
      if (isStaticHiddenEl(el)) continue;
      var cssHidden = isHiddenEl(el);
      var tag = (el.tagName || '').toUpperCase();
      if (tag === 'FIGURE') {
        if (el.parentElement && el.parentElement.closest && el.parentElement.closest('figure')) continue;
        if (figSet[figIdx] && !cssHidden) {
          el.setAttribute('data-pharos-block-change', '1');
          markDetailsAncestors(el);
          matched.push(el);
        }
        figIdx++;
        continue;
      }
      if (tag === 'SVG') {
        if (el.closest && el.closest('figure')) continue;
        if (el.parentElement && el.parentElement.closest && el.parentElement.closest('svg')) continue;
        if (svgSet[svgIdx] && !cssHidden) {
          el.setAttribute('data-pharos-block-change', '1');
          markDetailsAncestors(el);
          matched.push(el);
        }
        svgIdx++;
        continue;
      }
      if (!hasFps) continue;
      if (isInsideAtomicBlock(el, rootBoundary)) continue;
      var isAtomic = (tag === 'TR' || tag === 'PRE' || tag === 'BLOCKQUOTE' || isKpiBox(el));
      var isLi = (tag === 'LI');
      var isLeaf = !!CHANGE_LEAF_TAGS[tag] && !isInsideLiOwnText(el, rootBoundary);
      if (!isAtomic && !isLi && !isLeaf) continue;
      var norm = blockNormText(el);
      if (!norm) continue;
      var fp = hashNormText(norm);
      var occ = seenFpOcc[fp] || 0;
      seenFpOcc[fp] = occ + 1;
      if (!cssHidden && (fpSet[fp + '#' + occ] || fpSet[fp])) {
        el.setAttribute('data-pharos-block-change', '1');
        markDetailsAncestors(el);
        matched.push(el);
      }
    }
    return matched;
  }
  function appendSectionBadge(secNode, kind, sectionTitle){
    var overlay = getOrCreateChangeOverlay();
    if (!overlay) return;
    var badge = document.createElement('span');
    badge.className = 'pharos-change-badge ' + (kind === 'added' ? 'pharos-change-badge-added' : 'pharos-change-badge-modified');
    badge.setAttribute('data-pharos-change-badge', kind === 'added' ? 'added' : 'modified');
    if (sectionTitle) badge.setAttribute('data-pharos-change-badge-section', sectionTitle);
    badge.textContent = kind === 'added' ? 'New' : 'Updated';
    var tag = (secNode.tagName || '').toUpperCase();
    var isHeading = !!CHANGE_HEADING_TAGS[tag];
    // Render inside the dedicated document.body overlay so report DOM children, :last-child
    // margins, and section positioning contexts remain 100% untouched (0px layout shift).
    overlay.appendChild(badge);
    changeBadgePairs.push({ secNode: secNode, badge: badge, isHeading: isHeading });
  }
  function getElementTop(el){
    var anchor = el;
    if (anchor && isInClosedDetails(anchor)) {
      var cur = anchor.parentElement;
      while (cur && cur.nodeType === 1) {
        if ((cur.tagName || '').toUpperCase() === 'DETAILS' && !cur.open && !cur.hasAttribute('open')) {
          anchor = cur;
        }
        cur = cur.parentElement;
      }
    }
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { top: 0 };
    var top = Math.round((rect.top || 0) + scrollY);
    return isFinite(top) ? top : 0;
  }
  function applyChangeHighlights(payload){
    clearChangeHighlights();
    if (!payload || !payload.enabled || !document.body) {
      try { window.parent.postMessage({ type: 'pharos:change-targets', targets: [] }, '*'); } catch (e) {}
      scheduleLayout(40, false);
      return;
    }
    var sec = collectSectionNodes();
    var staticKeys = computeStaticSectionKeys(sec);
    var domByTitleKey = staticKeys.byKey;
    // 1. Content outside named sections (leading intro/KPIs, inter-section prose, trailing notes, or whole body)
    var outsideMatchedAfterIntro = [];
    if (payload.introChanged) {
      var firstSecNode = sec.list.length > 0 ? sec.list[0].node : null;
      var outsideEls = collectOutsideSectionElements(sec);
      var introMatched = highlightMatchingBlocks(
        outsideEls,
        document.body,
        payload.introChangedBlockFingerprints,
        payload.introChangedFigureIndices,
        payload.introChangedSvgIndices
      );
      var beforeFirst = [];
      for (var m = 0; m < introMatched.length; m++) {
        var node = introMatched[m];
        if (
          !firstSecNode ||
          (firstSecNode.compareDocumentPosition && (node.compareDocumentPosition(firstSecNode) & 4))
        ) {
          beforeFirst.push(node);
        } else {
          outsideMatchedAfterIntro.push(node);
        }
      }
      if (beforeFirst.length > 0) {
        changeTargetNodes.push({
          key: 'intro',
          label: sec.list.length > 0 ? 'Summary & KPIs' : 'Updated content',
          kind: 'modified',
          sectionIndex: -1,
          el: beforeFirst[0]
        });
      }
    }
    // 2. Added and modified sections
    var secDiffs = Array.isArray(payload.sections) ? payload.sections : [];
    for (var i = 0; i < secDiffs.length; i++) {
      var sd = secDiffs[i];
      if (!sd) continue;
      var domIdx = -1;
      if (typeof sd.titleKey === 'string' && sd.titleKey) {
        domIdx = Object.prototype.hasOwnProperty.call(domByTitleKey, sd.titleKey)
          ? domByTitleKey[sd.titleKey]
          : -1;
      } else if (
        typeof sd.sectionIndex === 'number' &&
        sec.list[sd.sectionIndex] &&
        staticKeys.keyByVisibleIndex[sd.sectionIndex]
      ) {
        domIdx = sd.sectionIndex;
      }
      if (domIdx < 0) continue;
      var entry = sec.list[domIdx];
      if (!entry || !entry.node) continue;
      var secNode = entry.node;
      var secTag = (secNode.tagName || '').toUpperCase();
      var isHeadingSec = !sec.contain || !!CHANGE_HEADING_TAGS[secTag];
      var kind = sd.kind === 'added' ? 'added' : 'modified';
      secNode.setAttribute('data-pharos-change', kind);
      appendSectionBadge(secNode, kind, entry.title);
      var jumpAnchor = secNode;
      if (kind === 'modified') {
        var nextEntry = sec.list[domIdx + 1];
        var sliceEls = isHeadingSec
          ? collectElementsBetween(secNode, nextEntry ? nextEntry.node : null, true)
          : collectContainerOwnElements(secNode);
        var matchedBlocks = highlightMatchingBlocks(
          sliceEls,
          isHeadingSec ? document.body : secNode,
          sd.changedBlockFingerprints,
          sd.changedFigureIndices,
          sd.changedSvgIndices
        );
        if (matchedBlocks.length > 0) {
          jumpAnchor = matchedBlocks[0];
        } else {
          secNode.setAttribute('data-pharos-change-section-only', '1');
        }
      }
      var targetKey = 'sec:' + domIdx;
      changeTargetNodes.push({
        key: targetKey,
        label: sd.title || entry.title,
        kind: kind,
        sectionIndex: domIdx,
        el: jumpAnchor
      });
    }
    if (outsideMatchedAfterIntro.length > 0) {
      changeTargetNodes.push({
        key: 'outside:after',
        label: 'Additional notes',
        kind: 'modified',
        sectionIndex: -1,
        el: outsideMatchedAfterIntro[0]
      });
    }
    repositionChangeBadges();
    sendChangeTargets();
    scheduleLayout(40, false);
  }
  function pulseChangeTarget(key){
    clearChangePulse();
    var target = null;
    for (var i = 0; i < changeTargetNodes.length; i++) {
      if (changeTargetNodes[i].key === key) {
        target = changeTargetNodes[i].el;
        break;
      }
    }
    if (!target) return;
    // Open any closed ancestor <details> so the changed block is visible immediately
    var cur = target.parentElement;
    var openedDetails = false;
    while (cur && cur.nodeType === 1) {
      if ((cur.tagName || '').toUpperCase() === 'DETAILS' && !cur.open) {
        cur.open = true;
        openedDetails = true;
      }
      cur = cur.parentElement;
    }
    if (openedDetails) scheduleLayout(30, true);
    changePulsedEl = target;
    target.setAttribute('data-pharos-change-pulse', '1');
    changePulseTimer = setTimeout(clearChangePulse, 1800);
  }
  function scheduleSections(delay){
    if (sectionsTimer) clearTimeout(sectionsTimer);
    sectionsTimer = setTimeout(function(){
      sectionsTimer = null;
      sendSections();
    }, typeof delay === 'number' ? delay : 80);
  }
  var userLayoutTimer = null;
  var layoutQueuedAt = 0;
  function sendLayout(userAction){
    repositionChangeBadges();
    sendHeight(userAction);
    scheduleSections(80);
  }
  function scheduleLayout(delay, userAction){
    var ms = typeof delay === 'number' ? delay : 40;
    if (userAction === true) {
      if (userLayoutTimer) clearTimeout(userLayoutTimer);
      userLayoutTimer = setTimeout(function(){
        userLayoutTimer = null;
        sendLayout(true);
      }, ms);
      return;
    }
    var now = Date.now();
    if (layoutTimer && layoutQueuedAt && (now - layoutQueuedAt) >= 250) {
      return;
    }
    if (layoutTimer) clearTimeout(layoutTimer);
    if (!layoutQueuedAt) layoutQueuedAt = now;
    layoutTimer = setTimeout(function(){
      layoutTimer = null;
      layoutQueuedAt = 0;
      sendLayout(false);
    }, ms);
  }
  function postExplain(term){
    if (typeof term !== 'string') return;
    var clean = term.trim().slice(0, 80);
    if (clean) {
      window.parent.postMessage({ type: 'pharos:explain-term', term: clean, fromClick: true }, '*');
    }
  }
  document.addEventListener('click', function(ev){
    if (!ev || ev.isTrusted !== false) lastClickAt = Date.now();
  }, true);
  document.addEventListener('keydown', function(ev){
    if (!ev || ev.isTrusted !== false) lastClickAt = Date.now();
  }, true);
  window.pharos = Object.assign(window.pharos || {}, {
    openFile: function(fileId){
      if (typeof fileId === 'string' && fileId) {
        window.parent.postMessage({ type: 'pharos:open-file', fileId: fileId }, '*');
      }
    },
    openItem: function(itemId){
      if (typeof itemId === 'string' && itemId) {
        window.parent.postMessage({ type: 'pharos:open-item', itemId: itemId }, '*');
      }
    },
    explainTerm: function(term){
      if (Date.now() - lastClickAt <= 1000) {
        postExplain(term);
      }
    }
  });
  window.addEventListener('message', function(ev){
    if (!ev || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'pharos:theme') {
      // A report written for light only stays light in dark mode, its pop-up notes too.
      var lightOnly = !!document.querySelector('style[data-pharos-light-only]');
      document.documentElement.classList.toggle('dark', ev.data.theme === 'dark' && !lightOnly);
      setTimeout(sendLayout, 30);
    } else if (ev.data.type === 'pharos:fields-values' && ev.data.values) {
      applyFields(ev.data.values);
    } else if (ev.data.type === 'pharos:outline-field' && ev.source === window.parent) {
      outlineField(ev.data.key);
    } else if (ev.data.type === 'pharos:highlight-changes' && ev.source === window.parent) {
      applyChangeHighlights(ev.data);
    } else if (ev.data.type === 'pharos:pulse-change' && ev.source === window.parent) {
      pulseChangeTarget(ev.data.key);
    } else if (ev.data.type === 'pharos:flush-fields' && ev.source === window.parent) {
      flushFields();
      try {
        window.parent.postMessage({ type: 'pharos:fields-flushed', seq: ev.data.seq }, '*');
      } catch (e) {}
    }
  });
  document.addEventListener('input', onFieldEvent, true);
  document.addEventListener('change', onFieldEvent, true);
  // Recount answers after the report's own handlers ran (they may show or hide follow-ups)
  function onCountEvent(ev){
    var el = ev && ev.target;
    if (el && getFieldKind(el) === 'checkbox') {
      var key = getFieldKey(el);
      if (key) touchedKeys[key] = true;
    }
    scheduleSections(120);
  }
  document.addEventListener('input', onCountEvent, true);
  document.addEventListener('change', onCountEvent, true);
  document.addEventListener('toggle', function(){
    var isTrustedRecent = (Date.now() - lastClickAt) <= 500;
    scheduleLayout(30, isTrustedRecent);
  }, true);
  if (typeof MutationObserver !== 'undefined' && document.body) {
    try {
      new MutationObserver(function(){ scheduleLayout(80, false); }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['hidden', 'style', 'class', 'open', 'disabled', 'aria-hidden']
      });
    } catch (e) {}
  }
  var activePop = null;
  var activeAnchor = null;
  function closeTermPop(restoreFocus){
    if (activePop && activePop.parentNode) activePop.parentNode.removeChild(activePop);
    if (activeAnchor) {
      activeAnchor.classList.remove('pharos-term-open');
      activeAnchor.setAttribute('aria-expanded', 'false');
      if (restoreFocus && typeof activeAnchor.focus === 'function') {
        try { activeAnchor.focus(); } catch (e) {}
      }
    }
    activePop = null;
    activeAnchor = null;
    setTimeout(sendHeight, 30);
  }
  function openTermPop(anchor, term, tip, fromKeyboard){
    if (activeAnchor === anchor) {
      closeTermPop(Boolean(fromKeyboard));
      return;
    }
    closeTermPop(false);
    if (!document.body) return;
    var pop = document.createElement('div');
    pop.className = 'pharos-term-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('tabindex', '-1');
    pop.setAttribute('aria-label', term ? ('Explanation of ' + term) : 'Term explanation');
    var head = document.createElement('div');
    head.className = 'pharos-term-head';
    var titleEl = document.createElement('strong');
    titleEl.className = 'pharos-term-title';
    titleEl.textContent = term || 'Plain meaning';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pharos-term-close';
    closeBtn.setAttribute('aria-label', 'Close explanation');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', function(e){
      e.stopPropagation();
      closeTermPop(true);
    });
    head.appendChild(titleEl);
    head.appendChild(closeBtn);
    pop.appendChild(head);

    var bodyEl = document.createElement('p');
    bodyEl.className = 'pharos-term-body';
    bodyEl.textContent = tip;
    pop.appendChild(bodyEl);
    // No "ask" button: Pharos does not ask agents for reports; the explanation is the whole popover.

    var docW = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0, 340);
    var docH = Math.max(document.body.scrollHeight || 0, document.documentElement.scrollHeight || 0);
    pop.style.visibility = 'hidden';
    document.body.appendChild(pop);
    var rect = anchor.getBoundingClientRect();
    var popW = pop.offsetWidth || 300;
    var popH = pop.offsetHeight || 120;
    var scrollX = window.scrollX || window.pageXOffset || 0;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var left = Math.min(Math.max(12, rect.left + scrollX), Math.max(12, docW - popW - 12));
    var top = rect.bottom + scrollY + 8;
    if (top + popH + 12 > docH && rect.top + scrollY - popH - 8 >= 8) {
      top = rect.top + scrollY - popH - 8;
    }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.visibility = 'visible';
    pop.addEventListener('focusout', function(){
      setTimeout(function(){
        if (!activePop) return;
        var ae = document.activeElement;
        if (ae && (activePop.contains(ae) || ae === activeAnchor)) return;
        closeTermPop(false);
      }, 0);
    });
    anchor.classList.add('pharos-term-open');
    anchor.setAttribute('aria-expanded', 'true');
    activePop = pop;
    activeAnchor = anchor;
    if (fromKeyboard && typeof pop.focus === 'function') {
      try { pop.focus({ preventScroll: true }); } catch (e) {}
    }
    setTimeout(sendHeight, 30);
  }
  var ROLE_SKIP_TAGS = { TD: 1, TH: 1, TR: 1, TABLE: 1, LI: 1, DT: 1, DD: 1 };
  function shouldSkipTermActivation(termEl, target){
    if (!termEl) return true;
    var termTag = termEl.tagName ? termEl.tagName.toUpperCase() : '';
    if (
      termTag === 'LABEL' ||
      termTag === 'INPUT' ||
      termTag === 'SELECT' ||
      termTag === 'TEXTAREA' ||
      termTag === 'SUMMARY' ||
      termTag === 'OPTION'
    ) {
      return true;
    }
    if (termTag === 'A' && termEl.hasAttribute('href')) return true;
    if (termTag === 'BUTTON' && !termEl.hasAttribute('data-explain')) return true;
    var hit =
      target && target.closest
        ? target.closest('a[href],button,input,select,textarea,label,summary,option')
        : null;
    if (hit && hit !== termEl) return true;
    return false;
  }
  function handleTermActivate(el, ev, fromKeyboard){
    if (!el || (ev && ev.isTrusted === false)) return;
    lastClickAt = Date.now();
    var tip = (el.getAttribute('data-tip') || '').trim();
    var term = (el.getAttribute('data-explain') || el.textContent || '').trim().slice(0, 80);
    // A term with an explanation opens it in place; nothing is sent to Pharos (it does not ask
    // agents for reports, so a click on a term never becomes a request).
    if (tip) openTermPop(el, term, tip, fromKeyboard);
  }
  function wireTermAccessibility(){
    try {
      var nodes = document.querySelectorAll('[data-tip],[data-explain]');
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (shouldSkipTermActivation(n, n)) continue;
        var tag = n.tagName ? n.tagName.toUpperCase() : '';
        if (tag !== 'BUTTON' && tag !== 'A' && !n.hasAttribute('tabindex')) {
          n.setAttribute('tabindex', '0');
          if (!n.hasAttribute('role') && !ROLE_SKIP_TAGS[tag]) n.setAttribute('role', 'button');
        }
        if (n.getAttribute('data-tip') && !n.hasAttribute('aria-expanded')) {
          n.setAttribute('aria-expanded', 'false');
        }
      }
    } catch (e) {}
  }
  function clearDiagramFocus(svg){
    if (!svg || !svg.hasAttribute('data-dg-focus')) return;
    svg.removeAttribute('data-dg-focus');
    var nodes = svg.querySelectorAll('[data-dg-node]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].removeAttribute('data-dg-selected');
      nodes[i].removeAttribute('data-dg-dim');
      nodes[i].setAttribute('aria-pressed', 'false');
    }
    var edges = svg.querySelectorAll('[data-dg-edge]');
    for (var j = 0; j < edges.length; j++) {
      edges[j].removeAttribute('data-dg-bright');
      edges[j].removeAttribute('data-dg-dim');
    }
    var notes = svg.querySelectorAll('[data-dg-note-edge]');
    for (var k = 0; k < notes.length; k++) {
      notes[k].removeAttribute('data-dg-dim');
    }
  }
  function clearAllDiagramFocus(exceptSvg){
    if (!document.querySelectorAll) return;
    var svgs = document.querySelectorAll('svg[data-pharos-dg][data-dg-focus]');
    for (var i = 0; i < svgs.length; i++) {
      if (svgs[i] !== exceptSvg) clearDiagramFocus(svgs[i]);
    }
  }
  function indexSet(raw){
    var map = {};
    var parts = String(raw || '').split(',');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (p) map[p] = true;
    }
    return map;
  }
  function clearChartFocus(svg){
    if (!svg || !svg.hasAttribute('data-ch-focus')) return;
    svg.removeAttribute('data-ch-focus');
    var focusables = svg.querySelectorAll('[data-ch-focus]');
    for (var f = 0; f < focusables.length; f++) {
      focusables[f].removeAttribute('data-ch-selected');
      focusables[f].setAttribute('aria-pressed', 'false');
    }
    var items = svg.querySelectorAll('[data-ch-item]');
    for (var i = 0; i < items.length; i++) {
      items[i].removeAttribute('data-ch-dim');
      items[i].removeAttribute('data-ch-selected');
    }
    var links = svg.querySelectorAll('[data-ch-link]');
    for (var j = 0; j < links.length; j++) {
      links[j].removeAttribute('data-ch-bright');
      links[j].removeAttribute('data-ch-dim');
    }
  }
  function clearAllChartFocus(exceptSvg){
    if (!document.querySelectorAll) return;
    var svgs = document.querySelectorAll('svg[data-pharos-ch][data-ch-focus]');
    for (var i = 0; i < svgs.length; i++) {
      if (svgs[i] !== exceptSvg) clearChartFocus(svgs[i]);
    }
  }
  function toggleChartFocus(svg, el){
    if (!svg || !el) return;
    var key = el.getAttribute('data-ch-focus');
    if (key === null) return;
    clearAllDiagramFocus(null);
    clearAllChartFocus(svg);
    if (svg.getAttribute('data-ch-focus') === key) {
      clearChartFocus(svg);
      return;
    }
    svg.setAttribute('data-ch-focus', key);
    var reachItems = indexSet(el.getAttribute('data-ch-reach-items'));
    var reachLinks = indexSet(el.getAttribute('data-ch-reach-links'));
    var focusables = svg.querySelectorAll('[data-ch-focus]');
    for (var f = 0; f < focusables.length; f++) {
      var fe = focusables[f];
      var isSel = fe.getAttribute('data-ch-focus') === key;
      fe.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      if (isSel) fe.setAttribute('data-ch-selected', '1'); else fe.removeAttribute('data-ch-selected');
    }
    var items = svg.querySelectorAll('[data-ch-item]');
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var iIdx = it.getAttribute('data-ch-item');
      if (reachItems[iIdx]) it.removeAttribute('data-ch-dim'); else it.setAttribute('data-ch-dim', '1');
    }
    var links = svg.querySelectorAll('[data-ch-link]');
    for (var j = 0; j < links.length; j++) {
      var lk = links[j];
      var lIdx = lk.getAttribute('data-ch-link');
      if (reachLinks[lIdx]) { lk.setAttribute('data-ch-bright', '1'); lk.removeAttribute('data-ch-dim'); }
      else { lk.removeAttribute('data-ch-bright'); lk.setAttribute('data-ch-dim', '1'); }
    }
  }
  function toggleDiagramFocus(svg, node){
    if (!svg || !node) return;
    var idx = node.getAttribute('data-dg-node');
    if (idx === null) return;
    clearAllChartFocus(null);
    clearAllDiagramFocus(svg);
    if (svg.getAttribute('data-dg-focus') === idx) {
      clearDiagramFocus(svg);
      return;
    }
    svg.setAttribute('data-dg-focus', idx);
    var reachNodes = indexSet(node.getAttribute('data-dg-reach-nodes'));
    var reachEdges = indexSet(node.getAttribute('data-dg-reach-edges'));
    var nodes = svg.querySelectorAll('[data-dg-node]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var nIdx = n.getAttribute('data-dg-node');
      var isSel = nIdx === idx;
      n.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      if (isSel) n.setAttribute('data-dg-selected', '1'); else n.removeAttribute('data-dg-selected');
      if (reachNodes[nIdx]) n.removeAttribute('data-dg-dim'); else n.setAttribute('data-dg-dim', '1');
    }
    var edges = svg.querySelectorAll('[data-dg-edge]');
    for (var j = 0; j < edges.length; j++) {
      var e = edges[j];
      var eIdx = e.getAttribute('data-dg-edge');
      if (reachEdges[eIdx]) { e.setAttribute('data-dg-bright', '1'); e.removeAttribute('data-dg-dim'); }
      else { e.removeAttribute('data-dg-bright'); e.setAttribute('data-dg-dim', '1'); }
    }
    var notes = svg.querySelectorAll('[data-dg-note-edge]');
    for (var k = 0; k < notes.length; k++) {
      var ne = notes[k];
      var neIdx = ne.getAttribute('data-dg-note-edge');
      if (reachEdges[neIdx]) ne.removeAttribute('data-dg-dim'); else ne.setAttribute('data-dg-dim', '1');
    }
  }
  document.addEventListener('click', function(ev){
    var target = ev.target;
    if (activePop && target && activePop.contains(target)) return;
    var dgNode = target && target.closest ? target.closest('[data-dg-node]') : null;
    if (dgNode) {
      var dgSvg = dgNode.closest ? dgNode.closest('svg[data-pharos-dg]') : null;
      if (dgSvg) {
        if (activePop) closeTermPop(false);
        toggleDiagramFocus(dgSvg, dgNode);
        return;
      }
    }
    var chEl = target && target.closest ? target.closest('[data-ch-focus]') : null;
    if (chEl) {
      var chSvg = chEl.closest ? chEl.closest('svg[data-pharos-ch]') : null;
      if (chSvg) {
        if (activePop) closeTermPop(false);
        toggleChartFocus(chSvg, chEl);
        return;
      }
    }
    clearAllDiagramFocus(null);
    clearAllChartFocus(null);
    var el = target && target.closest ? target.closest('[data-file-id]') : null;
    if (el) {
      closeTermPop(false);
      var id = el.getAttribute('data-file-id');
      if (id) window.pharos.openFile(id);
      return;
    }
    var itemEl = target && target.closest ? target.closest('[data-item-id]') : null;
    var nestedTerm = target && target.closest ? target.closest('[data-tip],[data-explain]') : null;
    if (
      itemEl &&
      !(
        nestedTerm &&
        nestedTerm !== itemEl &&
        itemEl.contains(nestedTerm) &&
        !shouldSkipTermActivation(nestedTerm, target)
      )
    ) {
      ev.preventDefault();
      closeTermPop(false);
      var itemId = itemEl.getAttribute('data-item-id');
      if (itemId) window.pharos.openItem(itemId);
      return;
    }
    var termEl = target && target.closest ? target.closest('[data-tip],[data-explain]') : null;
    if (termEl && !shouldSkipTermActivation(termEl, target) && (!ev || ev.isTrusted !== false)) {
      ev.preventDefault();
      handleTermActivate(termEl, ev, false);
      return;
    }
    if (activePop) closeTermPop(false);
  });
  document.addEventListener('keydown', function(ev){
    if (!ev) return;
    if (ev.key === 'Escape') {
      if (activePop) {
        closeTermPop(true);
        return;
      }
      clearAllDiagramFocus(null);
      clearAllChartFocus(null);
      return;
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.closest) {
      if (activePop && activePop.contains(ev.target)) return;
      var dgNode = ev.target.closest('[data-dg-node]');
      if (dgNode && ev.target === dgNode) {
        var dgSvg = dgNode.closest('svg[data-pharos-dg]');
        if (dgSvg) {
          ev.preventDefault();
          toggleDiagramFocus(dgSvg, dgNode);
          return;
        }
      }
      var chEl = ev.target.closest('[data-ch-focus]');
      if (chEl && ev.target === chEl) {
        var chSvg = chEl.closest('svg[data-pharos-ch]');
        if (chSvg) {
          ev.preventDefault();
          toggleChartFocus(chSvg, chEl);
          return;
        }
      }
      var termEl = ev.target.closest('[data-tip],[data-explain]');
      if (
        termEl &&
        ev.target === termEl &&
        !shouldSkipTermActivation(termEl, ev.target) &&
        (!ev || ev.isTrusted !== false)
      ) {
        ev.preventDefault();
        handleTermActivate(termEl, ev, true);
      }
    }
  });
  var MAX_IMAGE_SRC = 11500000;
  var MAX_IMAGES = 60;
  var SVG_STYLE_PROPS = ['fill','fill-opacity','stroke','stroke-width','stroke-opacity','stroke-dasharray','opacity','font-family','font-size','font-weight','text-anchor','dominant-baseline','color'];
  var LOCAL_FILE_IMAGE_RE = /^\\/api\\/files\\/[A-Za-z0-9._-]{1,128}\\/content(?:\\?[A-Za-z0-9._~&=%+-]{1,1024})?$/;
  function isPlainImageSrc(src){
    if (typeof src !== 'string' || src.length > MAX_IMAGE_SRC) return false;
    if (src.indexOf('data:image/') === 0) return true;
    return src.indexOf('..') === -1 && LOCAL_FILE_IMAGE_RE.test(src);
  }
  function zoomBlocked(el){
    return !!(el.closest && el.closest('a,button,[data-file-id],[data-item-id],[data-explain],[data-tip],[data-no-zoom],.pharos-term-pop'));
  }
  function svgToImageSrc(svg){
    try {
      var clone = svg.cloneNode(true);
      var from = [svg].concat([].slice.call(svg.querySelectorAll('*')));
      var to = [clone].concat([].slice.call(clone.querySelectorAll('*')));
      for (var i = 0; i < from.length && i < to.length; i++) {
        var cs = window.getComputedStyle(from[i]);
        var parts = [];
        for (var j = 0; j < SVG_STYLE_PROPS.length; j++) {
          var v = cs.getPropertyValue(SVG_STYLE_PROPS[j]);
          if (v) parts.push(SVG_STYLE_PROPS[j] + ':' + v);
        }
        if (parts.length) to[i].setAttribute('style', parts.join(';') + ';' + (to[i].getAttribute('style') || ''));
      }
      var box = svg.getBoundingClientRect();
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!clone.getAttribute('width') || /%/.test(clone.getAttribute('width'))) clone.setAttribute('width', String(Math.round(box.width) || 800));
      if (!clone.getAttribute('height') || /%/.test(clone.getAttribute('height'))) clone.setAttribute('height', String(Math.round(box.height) || 450));
      var text = new XMLSerializer().serializeToString(clone);
      return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(text)));
    } catch (e) {
      return null;
    }
  }
  function zoomableList(){
    var nodes = document.querySelectorAll('img, svg[data-zoom]');
    var list = [];
    for (var i = 0; i < nodes.length && list.length < MAX_IMAGES; i++) {
      var n = nodes[i];
      if (zoomBlocked(n) || isHiddenEl(n)) continue;
      if (n.tagName.toUpperCase() === 'IMG') {
        var src = n.getAttribute('src') || '';
        if (isPlainImageSrc(src)) list.push({ el: n, src: src, alt: n.getAttribute('alt') || '' });
      } else {
        list.push({ el: n, src: null, alt: n.getAttribute('aria-label') || n.getAttribute('data-zoom') || '' });
      }
    }
    return list;
  }
  function openImage(target){
    var list = zoomableList();
    var index = -1;
    var images = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var src = item.src || svgToImageSrc(item.el);
      if (!isPlainImageSrc(src)) continue;
      if (item.el === target) index = images.length;
      images.push({ src: src, alt: String(item.alt).slice(0, 200) });
    }
    if (index < 0) return;
    window.parent.postMessage({ type: 'pharos:open-image', src: images[index].src, alt: images[index].alt, index: index, images: images }, '*');
  }
  (function(){
    try {
      var st = document.createElement('style');
      st.setAttribute('data-pharos-zoom', '1');
      st.textContent = 'img[src^="data:image/"],img[src^="/api/files/"],svg[data-zoom]{cursor:zoom-in}a img,button img,[data-file-id] img,[data-explain] img,[data-tip] img,[data-no-zoom] img,a svg[data-zoom],button svg[data-zoom]{cursor:inherit}:where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary){border-bottom:1px dotted var(--faint,currentColor);cursor:help}:where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary):not(del):not(s):not(ins):not(u){text-decoration:none}[data-tip].pharos-term-open::after,[data-tip].pharos-term-open::before{display:none!important}.pharos-term-pop{position:absolute;z-index:9999;width:min(320px,calc(100vw - 24px));padding:12px 14px;border-radius:10px;border:1px solid #d7dbe3;background:#ffffff;color:#111315;box-shadow:0 10px 28px rgba(15,23,42,0.14);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;text-align:left}.pharos-term-pop:focus{outline:2px solid #1f4e9e;outline-offset:2px}.pharos-term-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:6px}.pharos-term-title{font-weight:700;font-size:14px;line-height:1.3}.pharos-term-close{flex:0 0 auto;width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:#5b6370;font-size:17px;line-height:1;cursor:pointer}.pharos-term-close:hover{background:#f1f3f7;color:#111315}.pharos-term-body{margin:0;font-size:13.5px;line-height:1.5;color:#464e5c}.pharos-term-foot{margin-top:10px;padding-top:8px;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end}.pharos-term-ask{border:1px solid #cfd6e4;border-radius:6px;background:#f5f8ff;color:#1f4e9e;font:600 12.5px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:5px 9px;cursor:pointer}.pharos-term-ask:hover{border-color:#1f4e9e}html.dark .pharos-term-pop{background:#171b24;color:#eef0f4;border-color:#2f3747;box-shadow:0 12px 30px rgba(0,0,0,0.45)}html.dark .pharos-term-pop:focus{outline-color:#7aa7ff}html.dark .pharos-term-close{color:#9aa3b2}html.dark .pharos-term-close:hover{background:#232936;color:#eef0f4}html.dark .pharos-term-body{color:#b4bccb}html.dark .pharos-term-foot{border-top-color:#293040}html.dark .pharos-term-ask{background:#17233b;border-color:#324a78;color:#7aa7ff}html.dark .pharos-term-ask:hover{border-color:#7aa7ff}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  })();
  document.addEventListener('click', function(ev){
    // Pharos itself opens the picture only right after the owner clicked in this frame
    if (!ev || ev.defaultPrevented) return;
    var t = ev.target;
    if (!t || !t.closest) return;
    var target = t.tagName && t.tagName.toUpperCase() === 'IMG' ? t : t.closest('svg[data-zoom]');
    if (!target || zoomBlocked(target)) return;
    lastClickAt = Date.now();
    openImage(target);
  });
  // Wheel hand-off: the frame is as tall as the report, so the page scrolls, not the frame.
  // Some browsers (Safari) do not pass a wheel out of a sandboxed frame; when nothing under the
  // pointer can scroll up or down, an up-and-down wheel goes to Pharos, which scrolls the page.
  // A mostly sideways wheel is never touched: it reaches wide tables, and at the edge the
  // browser's own two-finger swipe back and forward.
  function wheelRoom(el, dy, isRoot){
    if (!el || el.nodeType !== 1) return false;
    if (!isRoot) {
      var st = null;
      try { st = window.getComputedStyle(el); } catch (e) { return false; }
      if (!st || !/(auto|scroll|overlay)/.test(st.overflowY)) return false;
    }
    var top = el.scrollTop || 0;
    if (dy > 0) return top + el.clientHeight < el.scrollHeight - 1;
    return top > 0;
  }
  function wheelStaysInside(ev, dy){
    var root = document.scrollingElement || document.documentElement;
    for (var el = ev.target; el && el.nodeType === 1; el = el.parentElement || (el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null)) {
      if (el === root || el === document.body || el === document.documentElement) continue;
      if (wheelRoom(el, dy, false)) return true;
    }
    return wheelRoom(root, dy, true);
  }
  window.__pharosWheelReady = true;
  window.addEventListener('wheel', function(ev){
    if (!ev || ev.defaultPrevented || ev.ctrlKey || ev.metaKey) return;
    // A wheel that cannot be stopped is already being scrolled by the browser: never scroll twice
    if (ev.cancelable === false) return;
    var dx = Number(ev.deltaX) || 0;
    var dy = Number(ev.deltaY) || 0;
    // Only a wheel that goes mostly up or down is handed on; sideways stays with the browser
    if (Math.abs(dy) <= Math.abs(dx)) return;
    if (wheelStaysInside(ev, dy)) return;
    ev.preventDefault();
    try {
      window.parent.postMessage({ type: 'pharos:wheel', deltaY: dy, deltaMode: Number(ev.deltaMode) || 0 }, '*');
    } catch (e) {}
  }, { passive: false });
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(function(){ scheduleLayout(40, false); });
    if (document.body) ro.observe(document.body);
  }
  window.addEventListener('resize', function(){ scheduleLayout(80, false); });
${PHAROS_MEDIA_RUNTIME_BODY}
  window.addEventListener('load', function(){
    wireTermAccessibility();
    wireVideoAndMotion();
    sendHeight(false);
    scheduleSections(0);
    requestFields();
  });
  document.addEventListener('load', function(ev){
    if (ev && ev.target && (ev.target.tagName === 'IMG' || ev.target.tagName === 'VIDEO')) scheduleLayout(40, false);
  }, true);
  document.addEventListener('loadedmetadata', function(ev){
    if (ev && ev.target && ev.target.tagName === 'VIDEO') scheduleLayout(40, false);
  }, true);
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
    document.fonts.ready.then(function(){ sendLayout(); }, function(){});
  }
  if (document.readyState === 'complete') {
    wireTermAccessibility();
    wireVideoAndMotion();
    requestFields();
  }
${PHAROS_PICK_BLOCK}
  wireTermAccessibility();
  wireVideoAndMotion();
  setTimeout(sendHeight, 60);
  setTimeout(sendHeight, 250);
  scheduleSections(60);
})();
</script>`;

function escapeHtmlAttr(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Ensures any validated HTML report has a full document wrapper, strict CSP meta tag,
 * and the lightweight Pharos bridge (`pharos.openFile`, theme sync, auto-height).
 */
const BRIDGE_SCRIPT_TAG_RE = /<script\b[^>]*\bdata-pharos-bridge\s*=\s*["']?1["']?[^>]*>/i;

/** The text of every inline `<script>` in the document, joined. */
function scriptBodies(doc: string): string {
  const parts: string[] = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(doc); m; m = re.exec(doc)) parts.push(m[1] ?? '');
  return parts.join('\n');
}

function decodeHtmlAttrValue(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function isCspMetaTag(metaTag: string): boolean {
  const attrRe = /\bhttp-equiv\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(metaTag)) !== null) {
    const rawVal = match[1] ?? match[2] ?? match[3] ?? '';
    const decoded = decodeHtmlAttrValue(rawVal).trim().toLowerCase();
    if (decoded === 'content-security-policy' || decoded === 'content-security-policy-report-only') {
      return true;
    }
  }
  return false;
}

const HTML_RAW_TEXT_TAGS = new Set([
  'script',
  'style',
  'title',
  'textarea',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
]);

const HTML_HEAD_CONTENT_TAGS = new Set([
  'head',
  'base',
  'basefont',
  'bgsound',
  'link',
  'meta',
  'title',
  'noscript',
  'noframes',
  'style',
  'script',
  'template',
]);

interface ScannedHtmlTag {
  name: string;
  isClosing: boolean;
  start: number;
  end: number;
  /** For raw-text/RCDATA open tags, points past the matching closing tag (or doc.length if unclosed); otherwise equals `end`. */
  bodyEnd: number;
  raw: string;
}

/**
 * Lightweight HTML5-aware scanner for document-structure tags (`<html>`, `<head>`, `<meta>`,
 * `<body>`). Skips comments, declarations, quoted attribute values, and raw-text/RCDATA
 * element bodies (`<title>`, `<script>`, `<style>`, `<textarea>`, etc.) so `<head>` or `<meta>`
 * inside titles, comments, scripts, or attribute values cannot fool CSP stripping, injection,
 * or frame-style placement.
 */
function scanHtmlTags(doc: string): ScannedHtmlTag[] {
  const tags: ScannedHtmlTag[] = [];
  const len = doc.length;
  let i = 0;

  while (i < len) {
    const lt = doc.indexOf('<', i);
    if (lt === -1) break;

    // HTML comment: <!-- ... -->
    if (doc.startsWith('<!--', lt)) {
      const endComment = doc.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Declaration / bogus comment / processing instruction: <!doctype ...>, <![CDATA[...]]>, <?...?>
    const next = doc[lt + 1];
    if (next === '!' || next === '?') {
      if (doc.startsWith('<![CDATA[', lt)) {
        const endCdata = doc.indexOf(']]>', lt + 9);
        i = endCdata === -1 ? len : endCdata + 3;
        continue;
      }
      const gt = doc.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Check for opening or closing tag name: <[ / ]ASCII-alpha...
    let pos = lt + 1;
    let isClosing = false;
    if (doc[pos] === '/') {
      isClosing = true;
      pos += 1;
    }

    const nameStart = pos;
    if (pos >= len || !/[A-Za-z]/.test(doc[pos]!)) {
      i = lt + 1;
      continue;
    }
    while (pos < len && /[A-Za-z0-9:-]/.test(doc[pos]!)) {
      pos += 1;
    }
    const name = doc.slice(nameStart, pos).toLowerCase();

    // Advance to closing `>` while respecting single- and double-quoted attribute values
    let quote: '"' | "'" | null = null;
    while (pos < len) {
      const ch = doc[pos]!;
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

    const end = pos + 1;
    const raw = doc.slice(lt, end);
    let bodyEnd = end;
    i = end;

    // Skip entire body of raw-text / RCDATA elements until their matching closing tag
    if (!isClosing && HTML_RAW_TEXT_TAGS.has(name) && !/\/\s*>$/.test(raw)) {
      const closeRe = new RegExp(`</${name}(?:[\\s/>]|$)`, 'gi');
      closeRe.lastIndex = end;
      const closeMatch = closeRe.exec(doc);
      if (!closeMatch) {
        bodyEnd = len;
        i = len;
      } else {
        const closeGt = doc.indexOf('>', closeMatch.index + 2 + name.length);
        bodyEnd = closeGt === -1 ? len : closeGt + 1;
        i = bodyEnd;
      }
    }

    tags.push({ name, isClosing, start: lt, end, bodyEnd, raw });
  }

  return tags;
}

/** True when a slice between tags contains non-whitespace text outside HTML comments and declarations. */
function hasNonWhitespaceInterTagText(slice: string): boolean {
  let i = 0;
  const len = slice.length;
  while (i < len) {
    const ch = slice[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
      i += 1;
      continue;
    }
    if (slice.startsWith('<!--', i)) {
      const endComment = slice.indexOf('-->', i + 4);
      if (endComment === -1) return false;
      i = endComment + 3;
      continue;
    }
    if (slice[i] === '<' && (slice[i + 1] === '!' || slice[i + 1] === '?')) {
      if (slice.startsWith('<![CDATA[', i)) {
        const endCdata = slice.indexOf(']]>', i + 9);
        if (endCdata === -1) return false;
        i = endCdata + 3;
        continue;
      }
      const gt = slice.indexOf('>', i + 2);
      if (gt === -1) return false;
      i = gt + 1;
      continue;
    }
    return true;
  }
  return false;
}

interface HtmlDocumentStructure {
  firstHtml: ScannedHtmlTag | undefined;
  /** First effective `<head>` open tag that precedes any body-opening tag, stray `</head>`, or inter-tag text. */
  headOpen: ScannedHtmlTag | undefined;
  /** First `</head>` closing tag that closes `headOpen` (before any body-opening tag). */
  headClose: ScannedHtmlTag | undefined;
  /** Last real `</body>` closing tag. */
  lastBodyClose: ScannedHtmlTag | undefined;
  /** End offset of the last closed `<style>...</style>` element. */
  lastStyleEnd: number;
}

function analyzeHtmlDocumentStructure(doc: string): HtmlDocumentStructure {
  const tags = scanHtmlTags(doc);
  let firstHtml: ScannedHtmlTag | undefined;
  let headOpen: ScannedHtmlTag | undefined;
  let headClose: ScannedHtmlTag | undefined;
  let lastBodyClose: ScannedHtmlTag | undefined;
  let lastStyleEnd = -1;

  let headStillOpen = true;
  let prevBodyEnd = 0;

  for (const tag of tags) {
    if (!firstHtml && !tag.isClosing && tag.name === 'html') {
      firstHtml = tag;
    }
    if (tag.isClosing && tag.name === 'body') {
      lastBodyClose = tag;
    }
    if (!tag.isClosing && tag.name === 'style' && tag.bodyEnd > tag.end) {
      if (/<\/style[\s/>]*>$/i.test(doc.slice(tag.end, tag.bodyEnd))) {
        lastStyleEnd = tag.bodyEnd;
      }
    }

    if (headStillOpen) {
      // Any non-whitespace text outside comments/declarations/raw-text before `</head>`
      // causes HTML5 parsers to implicitly close `<head>` and open `<body>`.
      if (hasNonWhitespaceInterTagText(doc.slice(prevBodyEnd, tag.start))) {
        headStillOpen = false;
      } else if (tag.isClosing) {
        if (tag.name === 'head') {
          if (headOpen) headClose = tag;
          headStillOpen = false;
        }
      } else if (tag.name === 'html') {
        // Root element stays before/around head
      } else if (tag.name === 'head') {
        if (!headOpen) headOpen = tag;
      } else if (!headOpen) {
        // Any element before an explicit `<head>` (including `<script>`, `<title>`, `<noscript>`,
        // or `<p>`) means no leading `<head>` precedes it; force creating a leading `<head>` so
        // CSP `<meta>` is always parsed first inside `<head>` before any script or body content.
        headStillOpen = false;
      } else if (!HTML_HEAD_CONTENT_TAGS.has(tag.name)) {
        // Inside an explicit `<head>`, any body-opening element implicitly closes `<head>`.
        headStillOpen = false;
      }
    }

    prevBodyEnd = tag.bodyEnd;
  }

  return { firstHtml, headOpen, headClose, lastBodyClose, lastStyleEnd };
}

/**
 * Strips any author-supplied `<meta http-equiv="Content-Security-Policy" ...>` tags using
 * HTML-aware tokenization so an untrusted report can never suppress or weaken Pharos's CSP.
 */
function stripAuthorCspMetaTags(doc: string): string {
  const tags = scanHtmlTags(doc);
  const rangesToRemove: Array<{ start: number; end: number }> = [];
  for (const tag of tags) {
    if (!tag.isClosing && tag.name === 'meta' && isCspMetaTag(tag.raw)) {
      let end = tag.end;
      while (end < doc.length && (doc[end] === ' ' || doc[end] === '\t')) end += 1;
      if (doc[end] === '\r' && doc[end + 1] === '\n') end += 2;
      else if (doc[end] === '\n') end += 1;
      rangesToRemove.push({ start: tag.start, end });
    }
  }
  if (rangesToRemove.length === 0) return doc;
  let out = '';
  let cursor = 0;
  for (const r of rangesToRemove) {
    out += doc.slice(cursor, r.start);
    cursor = r.end;
  }
  out += doc.slice(cursor);
  return out;
}

function injectCspMetaAtTopOfHead(doc: string, cspTag: string): string {
  const { firstHtml, headOpen } = analyzeHtmlDocumentStructure(doc);

  if (headOpen) {
    const insertAt = headOpen.end;
    const nextChar = doc[insertAt];
    const trailing = nextChar === '\n' || nextChar === '\r' ? '' : '\n';
    return `${doc.slice(0, insertAt)}\n${cspTag}${trailing}${doc.slice(insertAt)}`;
  }

  if (firstHtml) {
    const insertAt = firstHtml.end;
    const nextChar = doc[insertAt];
    const trailing = nextChar === '\n' || nextChar === '\r' ? '' : '\n';
    return `${doc.slice(0, insertAt)}\n<head>\n${cspTag}\n</head>${trailing}${doc.slice(insertAt)}`;
  }

  return `${cspTag}\n${doc}`;
}

export interface NormalizeVisualReportOptions {
  /** Exact validated http(s)://host[:port] server origin allowed in `img-src` / `media-src` for opaque sandboxed iframes. */
  mediaOrigin?: string;
}

export function normalizeVisualReportHtml(
  html: string,
  title: string,
  options?: NormalizeVisualReportOptions,
): string {
  let doc = stripAuthorCspMetaTags(html.trim());
  const hasHtmlRoot = scanHtmlTags(doc).some((t) => !t.isClosing && t.name === 'html');
  const cspMetaContent = buildReportCspMeta(options?.mediaOrigin);
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${cspMetaContent}" />`;

  if (!hasHtmlRoot) {
    doc = `<!doctype html>
<html lang="en">
<head>
${cspTag}
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlAttr(title)}</title>
</head>
<body>
${doc}
</body>
</html>`;
  } else {
    doc = injectCspMetaAtTopOfHead(doc, cspTag);
  }

  // Only a real <script data-pharos-bridge="1"> tag counts: a report's own script may name the
  // marker in a selector (`script[data-pharos-bridge="1"]`), and treating that text as the bridge
  // left the report with no bridge at all (no height, no theme).
  const hasBridgeMarker = BRIDGE_SCRIPT_TAG_RE.test(doc);
  // A report that carries its own copy of the bridge sends height and file clicks itself; the words
  // must sit inside a script, not in the report's text or a code sample.
  const scriptText = scriptBodies(doc);
  const hasCustomBridge = scriptText.includes('pharos:open-file') && scriptText.includes('pharos:height');

  if (hasBridgeMarker) {
    doc = doc.replace(
      /<script\b[^>]*data-pharos-bridge="1"[^>]*>[\s\S]*?<\/script>/i,
      () => PHAROS_BRIDGE_SCRIPT,
    );
  } else if (!hasCustomBridge) {
    const { lastBodyClose } = analyzeHtmlDocumentStructure(doc);
    if (lastBodyClose) {
      doc = `${doc.slice(0, lastBodyClose.start)}${PHAROS_BRIDGE_SCRIPT}\n${doc.slice(lastBodyClose.start)}`;
    } else {
      doc = `${doc}\n${PHAROS_BRIDGE_SCRIPT}`;
    }
  } else if (
    PHAROS_MEDIA_RUNTIME_TAG_RE.test(doc) ||
    hasDeclarativeMotions(doc) ||
    /\bclass\s*=\s*["'][^"']*\bvideo-brief\b/i.test(doc) ||
    /\bdata-pharos-(?:impulse|player)\b/i.test(doc) ||
    /\bdata-(?:file|item)-id\s*=/i.test(doc) ||
    (/\bid\s*=\s*["'][^"']*_wrap["']/i.test(doc) && /\bid\s*=\s*["'][^"']*_stage["']/i.test(doc))
  ) {
    // Reports carrying a custom bridge still need the lightweight media/motion/player/citation runtime
    // (refreshed cleanly if an older standalone runtime was previously saved with the report).
    if (PHAROS_MEDIA_RUNTIME_TAG_RE.test(doc)) {
      doc = doc.replace(
        /<script\b[^>]*\bdata-pharos-media-runtime\s*=\s*["']?1["']?[^>]*>[\s\S]*?<\/script>/i,
        () => PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT,
      );
    } else {
      const { lastBodyClose } = analyzeHtmlDocumentStructure(doc);
      if (lastBodyClose) {
        doc = `${doc.slice(0, lastBodyClose.start)}${PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT}\n${doc.slice(lastBodyClose.start)}`;
      } else {
        doc = `${doc}\n${PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT}`;
      }
    }
  }

  return doc;
}

const PHAROS_EDITORIAL_BASE_MARKER = 'data-pharos-editorial="1"';
const PHAROS_FRAME_STYLE_MARKER = 'data-pharos-frame="1"';

/**
 * Swiss Base Kit (the class is still `pharos-editorial`), injected BEFORE a report's own styles
 * when shown inside Pharos. It is the base for every new report. All rules are scoped to
 * `.pharos-editorial` and wrapped in zero-specificity `:where(...)`, so reports without the class
 * render unchanged, and a report's own `<style>` can override any rule.
 *
 * The look matches the app (apps/web/src/index.css): one sans face, near-black ink, greys for
 * lines, one blue accent, orange only for what waits on the owner (`--slip` / `--warn`), red only
 * for errors (`--danger`). Hairline rules instead of boxes, 0–2 px corners, weights 400/600/700,
 * tabular numbers, sentence-case headings without letter-spaced capitals, and a calm number strip
 * (`.kpis`: numbers in columns with thin rules between them, no cards). Every older variable name
 * stays defined (`--serif` now points at the sans face) so reports written for the first kit keep
 * working.
 */
export const PHAROS_EDITORIAL_BASE = `<style ${PHAROS_EDITORIAL_BASE_MARKER}>
:where(.pharos-editorial){
  --ink:#111111;
  --mute:#555555;
  --faint:#666666;
  --rule:#e5e5e5;
  --rule-strong:#cccccc;
  --tint:#f2f2f2;
  --accent:#0047ff;
  --accent-soft:#ebebeb;
  --slip:#b54700;
  --slip-soft:#fff1e5;
  --warn:#b54700;
  --warn-soft:#fff1e5;
  --danger:#c4161c;
  --danger-soft:#fdecec;
  --ok:#333333;
  --sans:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;
  --serif:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  color:var(--ink);
  font-family:var(--sans);
  font-size:15px;
  font-weight:400;
  line-height:1.6;
  -webkit-font-smoothing:antialiased;
}
:where(html.dark .pharos-editorial){
  --ink:#ededed;
  --mute:#a3a3a3;
  --faint:#939393;
  --rule:#2a2a2a;
  --rule-strong:#3d3d3d;
  --tint:#1c1c1c;
  --accent:#6b9bff;
  --accent-soft:#262626;
  --slip:#ff9640;
  --slip-soft:#2b1a0c;
  --warn:#ff9640;
  --warn-soft:#2b1a0c;
  --danger:#ff7070;
  --danger-soft:#2e1414;
  --ok:#d4d4d4;
}
:where(.pharos-editorial),:where(.pharos-editorial *){box-sizing:border-box}
:where(.pharos-editorial) *::before,:where(.pharos-editorial) *::after{box-sizing:border-box}
:where(body.pharos-editorial,body:has(.pharos-editorial)){margin:0}
:where(.pharos-editorial.page,.pharos-editorial .page){max-width:960px;margin:0;padding:8px 0 48px}
:where(.pharos-editorial h1){margin:0 0 12px;font-family:var(--sans);font-weight:700;font-size:clamp(26px,3.2vw,32px);line-height:1.15;letter-spacing:-.02em;color:var(--ink)}
:where(.pharos-editorial .lead){margin:0 0 24px;max-width:68ch;font-size:15px;line-height:1.6;color:var(--mute)}
:where(.pharos-editorial h2){margin:0 0 10px;font-family:var(--sans);font-weight:600;font-size:20px;line-height:1.3;letter-spacing:-.01em;color:var(--ink)}
:where(.pharos-editorial h3){margin:18px 0 8px;font-family:var(--sans);font-weight:600;font-size:15px;line-height:1.35;color:var(--ink)}
:where(.pharos-editorial h4){margin:14px 0 6px;font-family:var(--sans);font-weight:600;font-size:13px;line-height:1.4;color:var(--ink)}
:where(.pharos-editorial p){margin:0 0 12px}
:where(.pharos-editorial strong,.pharos-editorial b){font-weight:600}
:where(.pharos-editorial a){color:var(--accent);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px}
:where(.pharos-editorial code,.pharos-editorial kbd,.pharos-editorial samp,.pharos-editorial pre){font-family:var(--mono);font-size:.9em}
:where(.pharos-editorial hr){margin:24px 0;border:0;border-top:1px solid var(--rule)}
:where(.pharos-editorial .kpis){display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0;padding:0;margin:0 0 28px;border-top:1px solid var(--ink);border-bottom:1px solid var(--rule)}
:where(.pharos-editorial .kpi){min-width:0;padding:12px 16px 14px;border-left:1px solid var(--rule)}
:where(.pharos-editorial .kpi:first-child){padding-left:0;border-left:0}
:where(.pharos-editorial .kpi .val){font-family:var(--sans);font-weight:700;font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.01em;color:var(--ink)}
:where(.pharos-editorial .kpi .lab){margin-top:4px;font-size:13px;line-height:1.4;color:var(--mute)}
:where(.pharos-editorial .kpi .delta){margin-top:2px;font-size:12px;line-height:1.4;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial .kpi.accent .val){color:var(--accent)}
:where(.pharos-editorial .kpi.slip .val,.pharos-editorial .kpi.warn .val){color:var(--slip)}
:where(.pharos-editorial .kpi.danger .val){color:var(--danger)}
:where(.pharos-editorial .kpi.ok .val){color:var(--ok)}
:where(.pharos-editorial section.sec){padding-top:24px;margin-top:28px;border-top:1px solid var(--rule)}
:where(.pharos-editorial .sec-num){display:inline-block;margin-right:8px;font-family:var(--sans);font-weight:600;font-size:13px;line-height:1;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial .sec-grid){display:grid;grid-template-columns:minmax(0,1fr) 220px;gap:18px 32px;align-items:start}
:where(.pharos-editorial aside.side){font-size:13px;line-height:1.5;color:var(--mute);padding-left:16px;border-left:1px solid var(--rule)}
:where(.pharos-editorial aside.side strong){color:var(--ink);font-weight:600}
:where(.pharos-editorial table){width:100%;border-collapse:collapse;margin:12px 0;font-size:14px;line-height:1.45}
:where(.pharos-editorial th){text-align:left;font-weight:600;font-size:13px;color:var(--ink);padding:8px 12px 8px 0;border-bottom:1px solid var(--ink)}
:where(.pharos-editorial td){padding:9px 12px 9px 0;border-bottom:1px solid var(--rule);vertical-align:top}
:where(.pharos-editorial td,.pharos-editorial th){font-variant-numeric:tabular-nums}
:where(.pharos-editorial .num){text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
:where(.pharos-editorial figure){margin:16px 0 8px}
:where(.pharos-editorial figcaption,.pharos-editorial .fig){margin-top:8px;font-size:12px;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial svg text){font-family:var(--sans)}
:where(.pharos-editorial .st){display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--ink);white-space:nowrap}
:where(.pharos-editorial .dot){display:inline-block;width:7px;height:7px;border-radius:0;background:var(--faint);flex:0 0 auto}
:where(.pharos-editorial .dot.ok){background:var(--ok)}
:where(.pharos-editorial .dot.slip,.pharos-editorial .dot.warn){background:var(--slip)}
:where(.pharos-editorial .dot.danger){background:var(--danger)}
:where(.pharos-editorial .dot.accent){background:var(--accent)}
:where(.pharos-editorial .compare){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;margin:16px 0;border-top:1px solid var(--ink);border-bottom:1px solid var(--rule)}
:where(.pharos-editorial .compare>*){min-width:0;padding:14px 18px 16px;border-left:1px solid var(--rule)}
:where(.pharos-editorial .compare>*:first-child){padding-left:0;border-left:0}
:where(.pharos-editorial .compare h3,.pharos-editorial .compare h4){margin:0 0 8px}
:where(.pharos-editorial .compare>*>:last-child){margin-bottom:0}
:where(.pharos-editorial .steps){list-style:none;margin:14px 0;padding:0;counter-reset:pharos-step;border-top:1px solid var(--rule)}
:where(.pharos-editorial .steps>li){position:relative;counter-increment:pharos-step;padding:11px 0 11px 36px;border-bottom:1px solid var(--rule)}
:where(.pharos-editorial .steps>li)::before{content:counter(pharos-step,decimal-leading-zero);position:absolute;left:0;top:11px;font-weight:600;font-size:13px;line-height:1.6;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial .steps>li>:last-child){margin-bottom:0}
:where(.pharos-editorial .callout){margin:16px 0;padding:12px 16px;border:1px solid var(--rule-strong);border-radius:2px;background:var(--tint);font-size:14px;line-height:1.55;color:var(--ink)}
:where(.pharos-editorial .callout.warn,.pharos-editorial .callout.slip){border-color:var(--slip);background:var(--slip-soft)}
:where(.pharos-editorial .callout.danger){border-color:var(--danger);background:var(--danger-soft)}
:where(.pharos-editorial .callout>:last-child){margin-bottom:0}
:where(.pharos-editorial .honesty){margin:20px 0 8px;padding:12px 16px;border-top:1px solid var(--ink);border-right:1px solid var(--rule);border-bottom:1px solid var(--rule);border-left:1px solid var(--rule);border-radius:0;font-size:13px;line-height:1.55;color:var(--mute)}
:where(.pharos-editorial .honesty strong,.pharos-editorial .honesty h3,.pharos-editorial .honesty h4){color:var(--ink)}
:where(.pharos-editorial .honesty>:last-child){margin-bottom:0}
:where(.pharos-editorial details){margin:12px 0;padding:10px 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule)}
:where(.pharos-editorial summary){cursor:pointer;font-weight:600;font-size:13px;color:var(--ink)}
:where(.pharos-editorial button[data-file-id],.pharos-editorial button[data-item-id]){appearance:none;display:inline-flex;align-items:center;gap:5px;padding:2px 8px;margin:1px 4px 1px 0;font-family:var(--sans);font-weight:600;font-size:12px;line-height:1.4;text-align:left;vertical-align:middle;max-width:100%;color:var(--accent);background:var(--tint);border:1px solid var(--rule);border-radius:2px;cursor:pointer;transition:border-color .12s ease,background-color .12s ease}
:where(.pharos-editorial button[data-file-id]:hover,.pharos-editorial button[data-item-id]:hover){border-color:var(--accent);background:var(--accent-soft)}
:where(.pharos-editorial button[data-file-id]:focus-visible,.pharos-editorial button[data-item-id]:focus-visible){outline:2px solid var(--accent);outline-offset:1px}
:where(.pharos-editorial .refs){display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:10px 0 14px;padding-top:8px;border-top:1px solid var(--rule)}
:where(.pharos-editorial .refs-label){font-size:12px;font-weight:600;color:var(--faint);margin-right:2px;white-space:nowrap}
:where(.pharos-editorial .refs>button[data-file-id],.pharos-editorial .refs>button[data-item-id]){display:inline-block;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
:where(.pharos-editorial .video-brief){margin:18px 0 12px;border:1px solid var(--rule-strong);border-radius:2px;background:transparent;overflow:hidden}
:where(.pharos-editorial .video-brief video,.pharos-editorial .video-brief audio){display:block;width:100%;background:#111111}
:where(.pharos-editorial .video-brief video){aspect-ratio:16/9;max-height:540px}
:where(.pharos-editorial .video-brief.ratio-4x3 video){aspect-ratio:4/3}
:where(.pharos-editorial .video-brief.ratio-9x16 video){aspect-ratio:9/16;max-width:360px}
:where(.pharos-editorial .video-brief .video-chapters){display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:0;border-top:1px solid var(--rule);background:transparent}
:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"]){grid-template-columns:repeat(2,minmax(0,1fr))}
:where(.pharos-editorial .video-brief button[data-seek]){appearance:none;display:flex;align-items:baseline;justify-content:space-between;gap:8px;width:100%;padding:8px 14px;font-family:var(--sans);font-size:13px;font-weight:400;line-height:1.4;text-align:left;color:var(--mute);background:transparent;border:0;border-bottom:1px solid var(--rule);border-radius:0;cursor:pointer;font-variant-numeric:tabular-nums;transition:background-color .12s ease,color .12s ease,box-shadow .12s ease}
:where(.pharos-editorial .video-brief .video-chapters:not([data-vb-cols="2"]) button[data-seek]:last-child){border-bottom:0}
:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(even)){border-left:1px solid var(--rule)}
:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:last-child),:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(odd):nth-last-child(2)){border-bottom:0}
:where(.pharos-editorial .video-brief button[data-seek]:hover){color:var(--ink);background:var(--tint)}
:where(.pharos-editorial .video-brief button[data-seek]:focus-visible){outline:2px solid var(--accent);outline-offset:-2px}
:where(.pharos-editorial .video-brief button[data-seek][aria-pressed="true"]){color:var(--ink);font-weight:600;background:var(--tint);box-shadow:inset 2px 0 0 var(--accent)}
:where(.pharos-editorial .video-brief figcaption){margin:0;padding:8px 14px;border-top:1px solid var(--rule);font-size:12px;color:var(--mute)}
@media (max-width:760px){
  :where(.pharos-editorial .sec-grid){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-editorial aside.side){padding-left:0;padding-top:10px;border-left:0;border-top:1px solid var(--rule)}
  :where(.pharos-editorial .kpi){padding-left:0;border-left:0}
  :where(.pharos-editorial .compare){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-editorial .compare>*){padding:12px 0;border-left:0;border-top:1px solid var(--rule)}
  :where(.pharos-editorial .compare>*:first-child){border-top:0}
}
@media (max-width:640px){
  :where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"]){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(even)){border-left:0}
  :where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(odd):nth-last-child(2)){border-bottom:1px solid var(--rule)}
}
</style>`;

/**
 * Style added when a report is shown inside Pharos: keeps whole words intact with
 * `overflow-wrap:break-word` (so short words and numbers like "06" never split across
 * lines), while wrapping URLs and inline code/IDs inside table cells with `anywhere` so
 * long identifiers never push a table wider than the frame. html and body never become a
 * scroll box (a report's `height:100vh; overflow:auto` would trap the wheel inside the frame):
 * the frame grows to the report's height and the page scrolls. Added last so it wins over
 * report styles.
 */
const FRAME_STYLE_RULES = `html,body{height:auto!important;max-height:none!important;overflow-y:visible!important}
body{overflow-wrap:break-word}
p,li,td,th,dd,dt,h1,h2,h3,h4,figcaption,blockquote{overflow-wrap:break-word}
td :is(a,code,kbd,samp),th :is(a,code,kbd,samp){overflow-wrap:anywhere}
p,li,dd,h1,h2,h3,h4,figcaption,blockquote{white-space:normal!important}
pre,code{white-space:pre-wrap;overflow-wrap:anywhere}
img,svg,video,canvas,table{max-width:100%}
:where(abbr[title]){text-decoration:none}
:root{--ph-chg-rail:#0047ff;--ph-chg-rail-soft:rgba(0,71,255,.28);--ph-chg-added-bg:rgba(0,71,255,.045);--ph-chg-block-bg:rgba(0,71,255,.075);--ph-chg-badge-bg:#0047ff;--ph-chg-badge-fg:#ffffff;--ph-chg-badge-mod-bg:rgba(0,71,255,.08);--ph-chg-badge-mod-fg:#0047ff;--ph-chg-badge-mod-border:rgba(0,71,255,.32);--ph-chg-outline:rgba(0,71,255,.45);--ph-pl-bg:#ffffff;--ph-pl-surface:#fafafa;--ph-pl-subtle:#f2f2f2;--ph-pl-ink:#111111;--ph-pl-mute:#555555;--ph-pl-faint:#666666;--ph-pl-rule:#e5e5e5;--ph-pl-border:#cccccc;--ph-pl-accent:#0047ff;--ph-pl-shadow:0 8px 24px rgba(0,0,0,.14)}
[data-pharos-change-overlay="1"]{position:absolute;top:0;left:0;width:100%;height:0;overflow:visible;pointer-events:none;z-index:20}
[data-pharos-change="added"]{background:var(--ph-chg-added-bg)!important;box-shadow:0 0 0 6px var(--ph-chg-added-bg)!important;outline:1px solid var(--ph-chg-outline)!important;outline-offset:6px!important;border-radius:2px}
[data-pharos-change="modified"]{outline:1px solid var(--ph-chg-rail-soft)!important;outline-offset:6px!important;border-radius:2px}
[data-pharos-change="modified"][data-pharos-change-section-only="1"]{background:var(--ph-chg-added-bg)!important;box-shadow:0 0 0 6px var(--ph-chg-added-bg)!important;outline-color:var(--ph-chg-outline)!important}
[data-pharos-block-change="1"]{background:var(--ph-chg-block-bg)!important;box-shadow:0 0 0 3px var(--ph-chg-block-bg)!important;border-radius:2px}
tr[data-pharos-block-change="1"]{background:var(--ph-chg-block-bg)!important;box-shadow:none!important}
tr[data-pharos-block-change="1"]>td:first-child,tr[data-pharos-block-change="1"]>th:first-child{box-shadow:inset 2px 0 0 var(--ph-chg-rail)}
figure[data-pharos-block-change="1"],svg[data-pharos-block-change="1"],.kpi[data-pharos-block-change="1"]{background:var(--ph-chg-added-bg)!important;outline:1.5px solid var(--ph-chg-outline)!important;outline-offset:3px!important;box-shadow:none!important}
details[data-pharos-change-inside="1"]>summary{background:var(--ph-chg-block-bg)!important;box-shadow:0 0 0 3px var(--ph-chg-block-bg)!important;border-radius:2px}
[data-pharos-change-pulse="1"]{outline:2px solid var(--ph-chg-rail)!important;outline-offset:3px!important;border-radius:2px}
.pharos-change-badge{position:absolute;top:0;right:4px;z-index:20;pointer-events:none;display:inline-flex;align-items:center;padding:1px 6px;font-family:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;font-size:11px;font-weight:600;line-height:1.45;letter-spacing:0;border-radius:2px;white-space:nowrap}
.pharos-change-badge-added{background:var(--ph-chg-badge-bg);color:var(--ph-chg-badge-fg);border:1px solid var(--ph-chg-badge-bg)}
.pharos-change-badge-modified{background:var(--ph-chg-badge-mod-bg);color:var(--ph-chg-badge-mod-fg);border:1px solid var(--ph-chg-badge-mod-border)}
[data-pharos-ref-row="1"]{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 12px}
[data-pharos-ref-row="1"]>[data-pharos-ref-label="1"]{font-size:12px;font-weight:600;color:var(--ph-pl-faint);margin-right:2px;white-space:nowrap}
[data-pharos-ref-row="1"]>button[data-file-id],[data-pharos-ref-row="1"]>button[data-item-id]{display:inline-block;margin:0!important;max-width:100%;white-space:nowrap!important;overflow:hidden;text-overflow:ellipsis;text-align:left;vertical-align:middle}
body [data-pharos-player-skinned="1"]{box-sizing:border-box;position:relative;margin:18px 0 12px;border:1px solid var(--ph-pl-border);border-radius:2px;background:var(--ph-pl-bg);overflow:visible;outline:none;container-type:inline-size;font-family:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"]:focus-visible{box-shadow:inset 0 0 0 2px var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"]{position:relative;margin:0 auto;border:0;border-radius:2px 2px 0 0;overflow:hidden}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]{box-sizing:border-box;position:absolute;inset:0;z-index:8;appearance:none;display:flex;align-items:center;justify-content:center;width:100%;height:100%;margin:0;padding:0;border:0;border-radius:0;background:#111111;cursor:pointer;overflow:hidden}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"][hidden]{display:none!important}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]::after{content:"";position:absolute;inset:0;z-index:1;background:rgba(17,17,17,.16);transition:background-color .15s ease;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:hover::after,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:focus-visible::after{background:rgba(17,17,17,.26)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] .pharos-pl-cover-img{position:absolute;inset:0;z-index:0;width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] .pharos-pl-cover-play{position:relative;z-index:2;display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:2px;background:rgba(17,17,17,.88);color:#ffffff;border:1px solid rgba(255,255,255,.32);box-shadow:0 6px 20px rgba(0,0,0,.32);transition:background-color .14s ease,border-color .14s ease,transform .14s ease;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] .pharos-pl-cover-play::before{content:"";display:block;width:15px;height:18px;margin-left:3px;background:currentColor;clip-path:polygon(10% 4%,96% 50%,10% 96%)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:hover .pharos-pl-cover-play,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:focus-visible .pharos-pl-cover-play{background:var(--ph-pl-accent);border-color:var(--ph-pl-accent);color:#ffffff;transform:scale(1.04)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:-2px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"]:not(.desktop){border-left:1px solid var(--ph-pl-rule);border-right:1px solid var(--ph-pl-rule);border-radius:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="hud"]{display:none}
body [data-pharos-player-skinned="1"][data-pharos-player-xray="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="hud"]{display:block}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"]{box-sizing:border-box;position:relative;display:flex;align-items:center;flex-wrap:nowrap;gap:8px;height:42px;margin:0;padding:0 12px;border:0;border-top:1px solid var(--ph-pl-rule);border-radius:0;background:var(--ph-pl-surface)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]{order:1;appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:3px;flex:0 0 32px;width:32px;height:28px;min-width:32px;padding:0;font-size:0;line-height:0;color:var(--ph-pl-bg);background:var(--ph-pl-ink);border:1px solid var(--ph-pl-ink);border-radius:2px;cursor:pointer;transition:opacity .12s ease,background-color .12s ease,color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]::before{content:"";display:block;width:10px;height:12px;background:currentColor;clip-path:polygon(12% 4%,96% 50%,12% 96%)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"][data-pharos-playing="1"]::before,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"][data-pharos-playing="1"]::after{content:"";display:block;width:3px;height:11px;background:currentColor;clip-path:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]:hover{opacity:.88}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"][data-pharos-playing="1"]{color:var(--ph-pl-ink);background:var(--ph-pl-bg);border-color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:1px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]{order:2;-webkit-appearance:none;appearance:none;flex:1 1 60px;min-width:60px;height:20px;margin:0;background:none;cursor:pointer;accent-color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-webkit-slider-runnable-track{height:2px;background:var(--ph-pl-border);border-radius:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:10px;height:10px;margin-top:-4px;border-radius:1px;border:0;background:var(--ph-pl-ink);transition:background-color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]:hover::-webkit-slider-thumb,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]:focus-visible::-webkit-slider-thumb{background:var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-moz-range-track{height:2px;background:var(--ph-pl-border);border-radius:0;border:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-moz-range-thumb{width:10px;height:10px;border-radius:1px;border:0;background:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="time"]{order:3;flex:0 0 auto;min-width:72px;text-align:right;font-family:inherit;font-size:12px;font-weight:400;color:var(--ph-pl-faint);font-variant-numeric:tabular-nums;white-space:nowrap}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"]{order:4;position:relative;appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:0 0 28px;width:28px;height:28px;padding:0;color:var(--ph-pl-mute);background:none;border:1px solid rgba(0,0,0,0);border-radius:2px;cursor:pointer;transition:color .12s ease,border-color .12s ease,background-color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"]:hover,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"][aria-expanded="true"]{color:var(--ph-pl-ink);border-color:var(--ph-pl-border);background:var(--ph-pl-bg)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"][data-pharos-has-custom="1"]::after{content:"";position:absolute;top:4px;right:4px;width:4px;height:4px;border-radius:0;background:var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:1px}
body [data-pharos-player-skinned="1"] .pharos-pl-ic{display:block;width:14px;height:14px;flex:0 0 auto;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"]{box-sizing:border-box;position:absolute;right:12px;bottom:calc(100% + 6px);z-index:25;width:276px;max-width:calc(100% - 24px);max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;margin:0;padding:10px;border:1px solid var(--ph-pl-border);border-radius:2px;background:var(--ph-pl-bg);box-shadow:var(--ph-pl-shadow)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"][hidden]{display:none!important}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-sec{display:flex;flex-direction:column;gap:5px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-sec-head{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--ph-pl-mute)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-sec-head .pharos-pl-ic{width:13px;height:13px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-rate-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-vp-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-vp-grid [data-pharos-player-btn="1"]{padding:0 4px;gap:3px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-tools{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding-top:6px;border-top:1px solid var(--ph-pl-rule)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-slot="toolbar"]{display:flex;flex-direction:column;gap:8px;margin:0;padding:8px 0 0;border:0;border-top:1px solid var(--ph-pl-rule);background:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-slot="toolbar"]:first-child{padding-top:0;border-top:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;padding:0 6px;font-family:inherit;font-size:11.5px;font-weight:400;line-height:1;font-variant-numeric:tabular-nums;color:var(--ph-pl-mute);background:none;border:1px solid var(--ph-pl-rule);border-radius:2px;cursor:pointer;white-space:nowrap;transition:color .12s ease,border-color .12s ease,background-color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"] .pharos-pl-ic{width:12px;height:12px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]:hover{color:var(--ph-pl-ink);border-color:var(--ph-pl-border);background:var(--ph-pl-surface)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"].active,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"][aria-pressed="true"]{color:var(--ph-pl-ink);font-weight:600;background:var(--ph-pl-subtle);border-color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:1px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]:disabled{opacity:.38;cursor:not-allowed;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-rate-native="1"][hidden]{display:none!important}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-vibe="1"]{margin:0;padding:0;border:0;background:none;font-family:inherit;font-size:11px;font-weight:400;letter-spacing:normal;text-transform:none;color:var(--ph-pl-faint)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-slot="meta"]{margin:0;padding:6px 0 0;border:0;border-top:1px solid var(--ph-pl-rule);border-radius:0;background:none;font-family:inherit;font-size:11px;line-height:1.4;color:var(--ph-pl-faint)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"]{display:grid;grid-template-columns:minmax(0,1fr);gap:0;margin:0;padding:0;border:0;border-top:1px solid var(--ph-pl-rule);border-radius:0 0 2px 2px;overflow:hidden;background:var(--ph-pl-bg)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"]{box-sizing:border-box;appearance:none;display:grid;grid-template-columns:24px minmax(0,1fr);align-items:baseline;gap:8px;width:100%;margin:0;padding:8px 14px;font-family:inherit;font-size:13px;font-weight:400;line-height:1.4;text-align:left;color:var(--ph-pl-mute);background:none;border:0;border-bottom:1px solid var(--ph-pl-rule);border-radius:0;cursor:pointer;transition:background-color .12s ease,color .12s ease,box-shadow .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"]:not([data-pharos-pl-cols="2"]) [data-pharos-player-slot="chapter"]:last-child{border-bottom:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(even){border-left:1px solid var(--ph-pl-rule)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:last-child,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(odd):nth-last-child(2){border-bottom:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"]:hover{color:var(--ph-pl-ink);background:var(--ph-pl-surface)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:-2px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"].active,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"][aria-current="step"]{color:var(--ph-pl-ink);font-weight:600;background:var(--ph-pl-subtle);box-shadow:inset 2px 0 0 var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] .pharos-pl-ch-idx{font-size:11.5px;font-weight:600;color:var(--ph-pl-faint);font-variant-numeric:tabular-nums}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapter"].active .pharos-pl-ch-idx,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapter"][aria-current="step"] .pharos-pl-ch-idx{color:var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] .pharos-pl-ch-lab{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@container (max-width:560px){
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"]{grid-template-columns:minmax(0,1fr)}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(even){border-left:0}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(odd):nth-last-child(2){border-bottom:1px solid var(--ph-pl-rule)}
}
@container (max-width:280px){
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"]{gap:4px;padding:0 8px}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]{flex:1 1 32px;min-width:32px}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="time"]{min-width:0;font-size:11px}
}
@media (max-width:640px){
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"]{padding:0 10px}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"]{grid-template-columns:minmax(0,1fr)}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(even){border-left:0}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(odd):nth-last-child(2){border-bottom:1px solid var(--ph-pl-rule)}
}`;

/** A report that styles its own dark mode sits on the Pharos page with no background of its own. */
export const PHAROS_FRAME_STYLE = `<style ${PHAROS_FRAME_STYLE_MARKER}>
html,body{background:transparent!important}
${FRAME_STYLE_RULES}
html.dark{--ph-chg-rail:#6b9bff;--ph-chg-rail-soft:rgba(107,155,255,.35);--ph-chg-added-bg:rgba(107,155,255,.08);--ph-chg-block-bg:rgba(107,155,255,.13);--ph-chg-badge-bg:#6b9bff;--ph-chg-badge-fg:#0b1220;--ph-chg-badge-mod-bg:rgba(107,155,255,.14);--ph-chg-badge-mod-fg:#9ec0ff;--ph-chg-badge-mod-border:rgba(107,155,255,.38);--ph-chg-outline:rgba(107,155,255,.5);--ph-pl-bg:#0d0d0d;--ph-pl-surface:#141414;--ph-pl-subtle:#1c1c1c;--ph-pl-ink:#ededed;--ph-pl-mute:#a3a3a3;--ph-pl-faint:#939393;--ph-pl-rule:#2a2a2a;--ph-pl-border:#3d3d3d;--ph-pl-accent:#6b9bff;--ph-pl-shadow:0 10px 28px rgba(0,0,0,.55)}
</style>`;

/**
 * A report written for light only keeps a light page in dark mode, so its dark text stays readable.
 * (Its own background stays in light mode too.) The `data-pharos-light-only` mark tells the bridge
 * never to switch the page to dark, so nothing inside it (pop-up notes included) turns dark.
 */
export const PHAROS_FRAME_STYLE_LIGHT_ONLY = `<style ${PHAROS_FRAME_STYLE_MARKER} data-pharos-light-only="1">
html{color-scheme:light}
html.dark,html.dark body{background-color:#ffffff}
html.dark .pharos-dg{--dg-bg:#ffffff;--dg-surface:#ffffff;--dg-subtle:#f2f2f2;--dg-ink:#111111;--dg-mute:#555555;--dg-faint:#666666;--dg-rule:#e5e5e5;--dg-border:#cccccc;--dg-line:#555555;--dg-accent:#0047ff;--dg-warn:#b54700;--dg-danger:#c4161c;--dg-ok:#333333}
html.dark .pharos-ch{--ch-bg:#ffffff;--ch-surface:#ffffff;--ch-subtle:#f2f2f2;--ch-ink:#111111;--ch-mute:#555555;--ch-faint:#666666;--ch-rule:#e5e5e5;--ch-border:#cccccc;--ch-total:#262626;--ch-accent:#0047ff;--ch-warn:#b54700;--ch-danger:#c4161c;--ch-ok:#333333}
html.dark .pharos-mo{--mo-bg:#ffffff;--mo-surface:#fafafa;--mo-subtle:#f2f2f2;--mo-ink:#111111;--mo-mute:#555555;--mo-faint:#666666;--mo-rule:#e5e5e5;--mo-border:#cccccc;--mo-accent:#0047ff;--mo-accent-soft:#ebebeb;--mo-warn:#b54700;--mo-danger:#c4161c;--mo-ok:#333333}
${FRAME_STYLE_RULES}
</style>`;

/** True when the report styles its own dark mode or opts into the dark-aware `.pharos-editorial` kit. */
export function reportStylesDarkMode(html: string): boolean {
  // Scripts and Pharos-injected styles are left out so injected dark rules never mask light-only reports.
  const withoutInjected = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(
      /<style\b[^>]*data-pharos-(?:editorial|frame|diagram-style|chart-style|motion-style)="1"[^>]*>[\s\S]*?<\/style>/gi,
      '',
    );
  if (
    /\bclass\s*=\s*(?:"[^"]*\bpharos-editorial\b[^"]*"|'[^']*\bpharos-editorial\b[^']*')/i.test(
      withoutInjected,
    )
  ) {
    return true;
  }
  return /html\.dark\b|\.dark\s+[a-z.#*[:]|prefers-color-scheme\s*:\s*dark|\[data-theme=["']?dark/i.test(
    withoutInjected,
  );
}

export function withPharosFrameStyle(html: string): string {
  const darkAware = reportStylesDarkMode(html);
  let out = html;

  if (!out.includes(PHAROS_EDITORIAL_BASE_MARKER)) {
    const { headOpen, firstHtml } = analyzeHtmlDocumentStructure(out);
    if (headOpen) {
      // Keep any leading Pharos CSP <meta> as the very first element inside <head>
      const headTags = scanHtmlTags(out);
      let insertAt = headOpen.end;
      for (const tag of headTags) {
        if (tag.start < headOpen.end) continue;
        if (!tag.isClosing && tag.name === 'meta' && isCspMetaTag(tag.raw)) {
          insertAt = tag.end;
        }
        break;
      }
      out = `${out.slice(0, insertAt)}\n${PHAROS_EDITORIAL_BASE}${out.slice(insertAt)}`;
    } else if (firstHtml) {
      const insertAt = firstHtml.end;
      out = `${out.slice(0, insertAt)}\n${PHAROS_EDITORIAL_BASE}${out.slice(insertAt)}`;
    } else {
      const doctypeMatch = /^\s*<!doctype\b[^>]*>/i.exec(out);
      if (doctypeMatch) {
        const insertAt = doctypeMatch.index + doctypeMatch[0].length;
        out = `${out.slice(0, insertAt)}\n${PHAROS_EDITORIAL_BASE}${out.slice(insertAt)}`;
      } else {
        out = `${PHAROS_EDITORIAL_BASE}\n${out}`;
      }
    }
  }

  out = compileReportDiagrams(out);
  out = compileReportCharts(out);
  out = compileReportMotions(out);

  const style = darkAware ? PHAROS_FRAME_STYLE : PHAROS_FRAME_STYLE_LIGHT_ONLY;
  const existingFrameTag = scanHtmlTags(out).find(
    (t) =>
      !t.isClosing &&
      t.name === 'style' &&
      /\bdata-pharos-frame\s*=\s*["']?1["']?/i.test(t.raw),
  );
  if (existingFrameTag) {
    out = `${out.slice(0, existingFrameTag.start)}${style}${out.slice(existingFrameTag.bodyEnd)}`;
  } else {
    const { headClose, lastStyleEnd } = analyzeHtmlDocumentStructure(out);
    if (headClose) {
      out = `${out.slice(0, headClose.start)}${style}\n${out.slice(headClose.start)}`;
    } else if (lastStyleEnd !== -1) {
      out = `${out.slice(0, lastStyleEnd)}\n${style}${out.slice(lastStyleEnd)}`;
    } else {
      out = `${style}\n${out}`;
    }
  }

  return out;
}
