/**
 * Lightweight, DOM-free metadata helpers for visual HTML reports.
 * Shared between `@pharos/server` (slim workspace projections) and `@pharos/web`
 * so hashes, section lists, and board blocks match identically whether full HTML
 * is loaded or omitted.
 */

export const MAX_REPORT_SECTIONS = 50;
const MAX_SECTION_TITLE_CHARS = 80;
const MAX_BOARD_JSON_CHARS = 100_000;

/**
 * Case-sensitive HTML named character references commonly used in prose, titles,
 * math, currency, and European text. Never fall back to lowercasing the entity
 * name: HTML named references are case-sensitive (e.g. `&rArr;` is `⇒`, `&rarr;` is `→`).
 */
const NAMED_ENTITIES: Record<string, string> = {
  // Core XML/HTML punctuation & whitespace
  amp: '&',
  AMP: '&',
  lt: '<',
  LT: '<',
  gt: '>',
  GT: '>',
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  // Typography & quotes
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  middot: '\u00B7',
  bull: '\u2022',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  sbquo: '\u201A',
  bdquo: '\u201E',
  laquo: '\u00AB',
  raquo: '\u00BB',
  lsaquo: '\u2039',
  rsaquo: '\u203A',
  prime: '\u2032',
  Prime: '\u2033',
  dagger: '\u2020',
  Dagger: '\u2021',
  permil: '\u2030',
  // Legal, symbols & currency
  copy: '\u00A9',
  COPY: '\u00A9',
  reg: '\u00AE',
  REG: '\u00AE',
  trade: '\u2122',
  sect: '\u00A7',
  para: '\u00B6',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  // Arrows (single and double, case-sensitive)
  larr: '\u2190',
  uarr: '\u2191',
  rarr: '\u2192',
  darr: '\u2193',
  harr: '\u2194',
  lArr: '\u21D0',
  uArr: '\u21D1',
  rArr: '\u21D2',
  dArr: '\u21D3',
  hArr: '\u21D4',
  // Math & fractions
  times: '\u00D7',
  divide: '\u00F7',
  plusmn: '\u00B1',
  minus: '\u2212',
  deg: '\u00B0',
  ne: '\u2260',
  le: '\u2264',
  ge: '\u2265',
  asymp: '\u2248',
  equiv: '\u2261',
  infin: '\u221E',
  frac14: '\u00BC',
  frac12: '\u00BD',
  frac34: '\u00BE',
  // Common Latin accented letters (lowercase & uppercase)
  aacute: '\u00E1', agrave: '\u00E0', acirc: '\u00E2', auml: '\u00E4', atilde: '\u00E3', aring: '\u00E5', aelig: '\u00E6',
  ccedil: '\u00E7', eacute: '\u00E9', egrave: '\u00E8', ecirc: '\u00EA', euml: '\u00EB',
  iacute: '\u00ED', igrave: '\u00EC', icirc: '\u00EE', iuml: '\u00EF', ntilde: '\u00F1',
  oacute: '\u00F3', ograve: '\u00F2', ocirc: '\u00F4', ouml: '\u00F6', otilde: '\u00F5', oslash: '\u00F8', oelig: '\u0153',
  uacute: '\u00FA', ugrave: '\u00F9', ucirc: '\u00FB', uuml: '\u00FC', yacute: '\u00FD', yuml: '\u00FF', szlig: '\u00DF',
  Aacute: '\u00C1', Agrave: '\u00C0', Acirc: '\u00C2', Auml: '\u00C4', Atilde: '\u00C3', Aring: '\u00C5', AElig: '\u00C6',
  Ccedil: '\u00C7', Eacute: '\u00C9', Egrave: '\u00C8', Ecirc: '\u00CA', Euml: '\u00CB',
  Iacute: '\u00CD', Igrave: '\u00CC', Icirc: '\u00CE', Iuml: '\u00CF', Ntilde: '\u00D1',
  Oacute: '\u00D3', Ograve: '\u00D2', Ocirc: '\u00D4', Ouml: '\u00D6', Otilde: '\u00D5', Oslash: '\u00D8', OElig: '\u0152',
  Uacute: '\u00DA', Ugrave: '\u00D9', Ucirc: '\u00DB', Uuml: '\u00DC', Yacute: '\u00DD', Yuml: '\u0178',
};

/** HTML5 numeric character reference remapping for Windows-1252 C1 control range (0x80..0x9F). */
const WIN1252_REMAP: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
};

/**
 * Forces a fresh flat string allocation detached from any parent V8 SlicedString
 * so caching short extracted metadata never pins multi-megabyte report HTML in memory.
 */
export function detachString(value: string): string {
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

function decodeNumericCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 0) return '\uFFFD';
  const mapped = WIN1252_REMAP[cp] ?? cp;
  if (mapped === 0 || mapped > 0x10ffff || (mapped >= 0xd800 && mapped <= 0xdfff)) {
    return '\uFFFD';
  }
  return String.fromCodePoint(mapped);
}

export function decodeHtmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#X[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (full, body: string) => {
    if (body.charCodeAt(0) === 35 /* '#' */) {
      const isHex = body.charCodeAt(1) === 120 /* 'x' */ || body.charCodeAt(1) === 88 /* 'X' */;
      const cp = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      return decodeNumericCodePoint(cp);
    }
    return NAMED_ENTITIES[body] ?? full;
  });
}

export function cleanSectionTitle(raw: string): string {
  const normalized = decodeHtmlEntities(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SECTION_TITLE_CHARS);
  return detachString(normalized);
}

export function isAsciiWhitespace(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 12 || ch === 13;
}

function isAsciiAlpha(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);
}

export function isTagNameChar(ch: number): boolean {
  return isAsciiAlpha(ch) || (ch >= 48 && ch <= 57) || ch === 45 || ch === 58;
}

export interface ParsedOpenTag {
  tagName: string;
  attrs: Map<string, string>;
  selfClosing: boolean;
  endIndex: number;
}

/**
 * Quote-aware HTML opening-tag parser starting at `<` (`startIdx`).
 * Properly skips `>` inside single- or double-quoted attribute values and keeps
 * attribute names separate from attribute values (so `title='data-section="x"'`
 * never matches `data-section`).
 */
export function parseOpenTag(html: string, startIdx: number): ParsedOpenTag | null {
  const len = html.length;
  let i = startIdx + 1;
  if (i >= len || !isAsciiAlpha(html.charCodeAt(i))) return null;

  const nameStart = i;
  while (i < len && isTagNameChar(html.charCodeAt(i))) i++;
  const tagName = html.slice(nameStart, i).toLowerCase();

  // Tag name must terminate at whitespace, '/', or '>'
  if (i < len) {
    const after = html.charCodeAt(i);
    if (!isAsciiWhitespace(after) && after !== 47 /* '/' */ && after !== 62 /* '>' */) {
      return null;
    }
  }

  const attrs = new Map<string, string>();
  let selfClosing = false;

  while (i < len) {
    while (i < len && isAsciiWhitespace(html.charCodeAt(i))) i++;
    if (i >= len) return null;

    const ch = html.charCodeAt(i);
    if (ch === 62 /* '>' */) {
      return { tagName, attrs, selfClosing, endIndex: i + 1 };
    }
    if (ch === 47 /* '/' */) {
      i++;
      if (i < len && html.charCodeAt(i) === 62 /* '>' */) {
        selfClosing = true;
        return { tagName, attrs, selfClosing, endIndex: i + 1 };
      }
      continue;
    }

    // Parse attribute name
    const attrStart = i;
    while (i < len) {
      const c = html.charCodeAt(i);
      if (isAsciiWhitespace(c) || c === 61 /* '=' */ || c === 47 /* '/' */ || c === 62 /* '>' */) {
        break;
      }
      i++;
    }
    const attrName = html.slice(attrStart, i).toLowerCase();
    while (i < len && isAsciiWhitespace(html.charCodeAt(i))) i++;

    let attrVal = '';
    if (i < len && html.charCodeAt(i) === 61 /* '=' */) {
      i++;
      while (i < len && isAsciiWhitespace(html.charCodeAt(i))) i++;
      if (i < len) {
        const quote = html.charCodeAt(i);
        if (quote === 34 /* '"' */ || quote === 39 /* "'" */) {
          i++;
          const valStart = i;
          while (i < len && html.charCodeAt(i) !== quote) i++;
          attrVal = html.slice(valStart, i);
          if (i < len) i++;
        } else {
          const valStart = i;
          while (i < len) {
            const c = html.charCodeAt(i);
            if (isAsciiWhitespace(c) || c === 62 /* '>' */) break;
            i++;
          }
          attrVal = html.slice(valStart, i);
        }
      }
    }

    // HTML5 rule: first occurrence of a duplicate attribute wins
    if (attrName && !attrs.has(attrName)) {
      attrs.set(attrName, attrVal);
    }
  }
  return null;
}

/** Finds the end index of a raw-text element (`<script>` or `<style>`) starting right after its opening tag. */
export function findRawTextClose(html: string, fromIdx: number, tagName: string): { contentEnd: number; closeEnd: number } {
  const len = html.length;
  const tagLen = tagName.length;
  let i = fromIdx;
  while (i < len) {
    const lt = html.indexOf('</', i);
    if (lt === -1) return { contentEnd: len, closeEnd: len };
    const candidate = html.slice(lt + 2, lt + 2 + tagLen).toLowerCase();
    if (candidate === tagName) {
      const afterPos = lt + 2 + tagLen;
      const afterCh = afterPos < len ? html.charCodeAt(afterPos) : 62;
      if (isAsciiWhitespace(afterCh) || afterCh === 47 /* '/' */ || afterCh === 62 /* '>' */) {
        const gt = html.indexOf('>', afterPos);
        return { contentEnd: lt, closeEnd: gt === -1 ? len : gt + 1 };
      }
    }
    i = lt + 2;
  }
  return { contentEnd: len, closeEnd: len };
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
 * Uses quote-aware opening-tag scanning so `>` or `data-section=` inside other
 * attribute values never corrupt extraction. Returned strings are detached from `html`.
 */
export function extractReportSectionTitles(html: string): string[] {
  if (!html) return [];

  const fromDataSection: string[] = [];
  const fromH2: string[] = [];
  const len = html.length;
  let i = 0;
  let navDepth = 0;
  let h2Depth = 0;
  let h2Chunks: string[] = [];

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (h2Depth > 0 && navDepth === 0) h2Chunks.push(html.slice(i));
      break;
    }

    if (lt > i && h2Depth > 0 && navDepth === 0) {
      h2Chunks.push(html.slice(i, lt));
    }

    // HTML comment: <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Closing tag: </tagName ...>
    if (lt + 1 < len && html.charCodeAt(lt + 1) === 47 /* '/' */) {
      let k = lt + 2;
      while (k < len && isTagNameChar(html.charCodeAt(k))) k++;
      const closeName = html.slice(lt + 2, k).toLowerCase();
      const gt = html.indexOf('>', k);
      i = gt === -1 ? len : gt + 1;
      if (closeName === 'nav' && navDepth > 0) {
        navDepth--;
      } else if (closeName === 'h2' && h2Depth > 0) {
        h2Depth--;
        if (h2Depth === 0 && navDepth === 0 && fromH2.length < MAX_REPORT_SECTIONS) {
          const title = cleanSectionTitle(h2Chunks.join(''));
          if (title) fromH2.push(title);
        }
        if (h2Depth === 0) h2Chunks = [];
      }
      continue;
    }

    // Declaration / processing instruction: <! ... > or <? ... >
    if (lt + 1 < len) {
      const nextCh = html.charCodeAt(lt + 1);
      if (nextCh === 33 /* '!' */ || nextCh === 63 /* '?' */) {
        const gt = html.indexOf('>', lt + 2);
        i = gt === -1 ? len : gt + 1;
        continue;
      }
    }

    const openTag = parseOpenTag(html, lt);
    if (!openTag) {
      // Plain '<' character in text (e.g. "a < b")
      if (h2Depth > 0 && navDepth === 0) h2Chunks.push('<');
      i = lt + 1;
      continue;
    }

    i = openTag.endIndex;

    if (openTag.tagName === 'script' || openTag.tagName === 'style') {
      if (!openTag.selfClosing) {
        i = findRawTextClose(html, i, openTag.tagName).closeEnd;
      }
      continue;
    }

    if (openTag.tagName === 'nav') {
      if (!openTag.selfClosing) navDepth++;
      continue;
    }

    if (navDepth > 0) continue;

    if (openTag.attrs.has('data-section') && fromDataSection.length < MAX_REPORT_SECTIONS) {
      const title = cleanSectionTitle(openTag.attrs.get('data-section') ?? '');
      if (title) fromDataSection.push(title);
    }

    if (openTag.tagName === 'h2' && !openTag.selfClosing) {
      if (h2Depth === 0) h2Chunks = [];
      h2Depth++;
    }
  }

  return fromDataSection.length > 0 ? fromDataSection : fromH2;
}

export function isBoardScriptTag(attrs: Map<string, string>): boolean {
  const type = attrs.get('type')?.trim().toLowerCase();
  if (type === 'application/pharos-board+json') return true;
  const id = attrs.get('id')?.trim();
  return type === 'application/json' && id === 'pharos-board';
}

/**
 * Extracts the raw board JSON block from a report's HTML (matching both modern
 * `<script type="application/pharos-board+json">` and legacy `<script type="application/json" id="pharos-board">`),
 * detached from the parent HTML string. Returns `null` when absent.
 */
export function extractBoardBlockFromHtml(html: string): string | null {
  if (!html || !/pharos-board/i.test(html)) return null;
  const len = html.length;
  let i = 0;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }
    const openTag = parseOpenTag(html, lt);
    if (!openTag) {
      i = lt + 1;
      continue;
    }
    if (openTag.tagName === 'script' && !openTag.selfClosing) {
      const close = findRawTextClose(html, openTag.endIndex, 'script');
      if (isBoardScriptTag(openTag.attrs)) {
        const raw = html.slice(openTag.endIndex, close.contentEnd);
        return raw.length <= MAX_BOARD_JSON_CHARS ? detachString(raw) : '';
      }
      i = close.closeEnd;
      continue;
    }
    i = openTag.endIndex;
  }
  return null;
}

/** Returns true when a report's HTML embeds a modern or legacy Pharos board block. */
export function htmlHasBoardBlock(html: string): boolean {
  return extractBoardBlockFromHtml(html) !== null;
}
