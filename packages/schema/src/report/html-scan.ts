export function escapeHtmlAttr(str: string): string {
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
export const BRIDGE_SCRIPT_TAG_RE = /<script\b[^>]*\bdata-pharos-bridge\s*=\s*["']?1["']?[^>]*>/i;

/** The text of every inline `<script>` in the document, joined. */
export function scriptBodies(doc: string): string {
  const parts: string[] = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(doc); m; m = re.exec(doc)) parts.push(m[1] ?? '');
  return parts.join('\n');
}

export function decodeHtmlAttrValue(raw: string): string {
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

export function isCspMetaTag(metaTag: string): boolean {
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

export const HTML_RAW_TEXT_TAGS = new Set([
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

export interface ScannedHtmlTag {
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
export function scanHtmlTags(doc: string): ScannedHtmlTag[] {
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

export function analyzeHtmlDocumentStructure(doc: string): HtmlDocumentStructure {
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
export function stripAuthorCspMetaTags(doc: string): string {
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
  const parts: string[] = [];
  let cursor = 0;
  for (const r of rangesToRemove) {
    parts.push(doc.slice(cursor, r.start));
    cursor = r.end;
  }
  parts.push(doc.slice(cursor));
  return parts.join('');
}

export function injectCspMetaAtTopOfHead(doc: string, cspTag: string): string {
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
