/**
 * Lightweight, DOM-free metadata helpers for visual HTML reports.
 * Shared between `@pharos/server` (slim workspace projections) and `@pharos/web`
 * so hashes, section lists, and board blocks match identically whether full HTML
 * is loaded or omitted.
 */

const MAX_REPORT_SECTIONS = 50;
const MAX_SECTION_TITLE_CHARS = 80;
const MAX_BOARD_JSON_CHARS = 100_000;

const STRIP_NON_BODY_RE = /<!--[\s\S]*?-->|<(nav|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const OPEN_TAG_RE = /<([a-z][a-z0-9:-]*)\b([^>]*?)>/gi;
const DATA_SECTION_ATTR_RE =
  /(?:^|\s)data-section\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/i;
const H2_ELEMENT_RE = /<h2\b[^>]*>([\s\S]*?)<\/h2>/gi;
const SCRIPT_BLOCK_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

const BASIC_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  middot: '·',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sbquo: '‚',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  plusmn: '±',
  deg: '°',
  sect: '§',
  para: '¶',
  bull: '•',
  dagger: '†',
  Dagger: '‡',
  permil: '‰',
  prime: '′',
  Prime: '″',
  rarr: '→',
  larr: '←',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
  ne: '≠',
  le: '≤',
  ge: '≥',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  frac14: '¼',
  frac12: '½',
  frac34: '¾',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  auml: 'ä',
  atilde: 'ã',
  aring: 'å',
  aelig: 'æ',
  ccedil: 'ç',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  euml: 'ë',
  iacute: 'í',
  igrave: 'ì',
  icirc: 'î',
  iuml: 'ï',
  ntilde: 'ñ',
  oacute: 'ó',
  ograve: 'ò',
  ocirc: 'ô',
  ouml: 'ö',
  otilde: 'õ',
  oslash: 'ø',
  uacute: 'ú',
  ugrave: 'ù',
  ucirc: 'û',
  uuml: 'ü',
  yacute: 'ý',
  yuml: 'ÿ',
  szlig: 'ß',
  Aacute: 'Á',
  Agrave: 'À',
  Acirc: 'Â',
  Auml: 'Ä',
  Atilde: 'Ã',
  Aring: 'Å',
  AElig: 'Æ',
  Ccedil: 'Ç',
  Eacute: 'É',
  Egrave: 'È',
  Ecirc: 'Ê',
  Euml: 'Ë',
  Iacute: 'Í',
  Igrave: 'Ì',
  Icirc: 'Î',
  Iuml: 'Ï',
  Ntilde: 'Ñ',
  Oacute: 'Ó',
  Ograve: 'Ò',
  Ocirc: 'Ô',
  Ouml: 'Ö',
  Otilde: 'Õ',
  Oslash: 'Ø',
  Uacute: 'Ú',
  Ugrave: 'Ù',
  Ucirc: 'Û',
  Uuml: 'Ü',
  Yacute: 'Ý',
};

/**
 * Forces a fresh flat string allocation detached from any parent V8 SlicedString
 * so caching short extracted metadata never pins multi-megabyte report HTML in memory.
 */
function detachString(value: string): string {
  if (value.length === 0) return '';
  let out = '';
  for (let i = 0; i < value.length; i += 4096) {
    const end = Math.min(value.length, i + 4096);
    const codes = new Array<number>(end - i);
    for (let j = i; j < end; j++) {
      codes[j - i] = value.charCodeAt(j);
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

function decodeBasicEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return BASIC_ENTITIES[body] ?? BASIC_ENTITIES[lower] ?? full;
  });
}

function cleanSectionTitle(raw: string): string {
  const normalized = decodeBasicEntities(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SECTION_TITLE_CHARS);
  return detachString(normalized);
}

/** Short deterministic content key for a report's HTML (length plus FNV-1a hash). */
export function hashReportHtml(html: string): string {
  let h = 2166136261;
  for (let i = 0; i < html.length; i++) {
    h ^= html.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${html.length}-${(h >>> 0).toString(36)}`;
}

/**
 * Extracts section titles from a visual report without requiring a DOM:
 * prefers `[data-section]` attributes on actual HTML opening tags outside `<nav>`,
 * falling back to `<h2>` headings matching `DOMParser` `textContent` normalization.
 * Returned strings are detached from `html`.
 */
export function extractReportSectionTitles(html: string): string[] {
  if (!html) return [];
  const cleaned = html.replace(STRIP_NON_BODY_RE, ' ');

  const fromDataSection: string[] = [];
  OPEN_TAG_RE.lastIndex = 0;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = OPEN_TAG_RE.exec(cleaned)) !== null) {
    const attrs = tagMatch[2] ?? '';
    if (!attrs || !/data-section/i.test(attrs)) continue;
    const attrMatch = DATA_SECTION_ATTR_RE.exec(attrs);
    if (!attrMatch) continue;
    const title = cleanSectionTitle(attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? '');
    if (!title) continue;
    fromDataSection.push(title);
    if (fromDataSection.length >= MAX_REPORT_SECTIONS) break;
  }
  if (fromDataSection.length > 0) return fromDataSection;

  const fromH2: string[] = [];
  H2_ELEMENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = H2_ELEMENT_RE.exec(cleaned)) !== null) {
    // Strip inline tags without adding artificial spaces so textContent matches DOMParser
    const innerText = (m[1] ?? '').replace(/<[^>]*>/g, '');
    const title = cleanSectionTitle(innerText);
    if (!title) continue;
    fromH2.push(title);
    if (fromH2.length >= MAX_REPORT_SECTIONS) break;
  }
  return fromH2;
}

function isBoardScriptTagAttrs(attrs: string): boolean {
  const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
  if (type === 'application/pharos-board+json') return true;
  const id = /\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1];
  return type === 'application/json' && id === 'pharos-board';
}

/**
 * Extracts the raw board JSON block from a report's HTML (matching both modern
 * `<script type="application/pharos-board+json">` and legacy `<script type="application/json" id="pharos-board">`),
 * detached from the parent HTML string. Returns `null` when absent.
 */
export function extractBoardBlockFromHtml(html: string): string | null {
  if (!html || !/pharos-board/i.test(html)) return null;
  SCRIPT_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCRIPT_BLOCK_RE.exec(html)) !== null) {
    if (isBoardScriptTagAttrs(m[1] ?? '')) {
      const raw = m[2] ?? '';
      return raw.length <= MAX_BOARD_JSON_CHARS ? detachString(raw) : '';
    }
  }
  return null;
}

/** Returns true when a report's HTML embeds a modern or legacy Pharos board block. */
export function htmlHasBoardBlock(html: string): boolean {
  return extractBoardBlockFromHtml(html) !== null;
}
