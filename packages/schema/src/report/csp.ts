import {
  extractExecutableScriptBodies,
  stripJsCommentsAndStrings,
} from '../connections.js';
import {
  DISALLOWED_MOTION_SLIDESHOW_ERROR,
  hasLiveMotionSlideshowMarkup,
} from '../motion/html.js';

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
