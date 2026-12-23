import {
  decodeHtmlEntities,
  extractBoardBlockFromHtml,
  findRawTextClose,
  isBoardScriptTag,
  isValidDocumentFieldKey,
  parseOpenTag,
  type ParsedOpenTag,
} from '@pharos/schema';
import { extractVisibleTextFromHtml } from './search.js';

/**
 * Turns stored report HTML and text files into compact readable text for agents.
 * Pure functions only: no storage, transport or MCP types, so any surface can reuse them.
 */

export interface TextSection {
  /** Null for content that comes before the first titled section. */
  title: string | null;
  text: string;
}

export type SavedFieldValues = Readonly<Record<string, { value: string | boolean }>>;

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'legend',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'tr',
  'ul',
]);

const TABLE_TAGS = new Set(['caption', 'table', 'tbody', 'tfoot', 'thead', 'tr']);

/** Elements that never have content or a close tag, so there is nothing to skip past. */
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

/** Elements whose content is never shown to a reader. */
const SKIPPED_TAGS = new Set(['head', 'nav', 'noscript', 'template']);

const HEADING_PREFIX: Record<string, string> = {
  h1: '# ',
  h2: '## ',
  h3: '### ',
  h4: '#### ',
  h5: '##### ',
  h6: '###### ',
};

const DATA_FIGURE_ATTRS = [
  'data-pharos-chart',
  'data-pharos-diagram',
  'data-pharos-motion',
] as const;

/** Inputs whose value is not shown to a reader as text. */
const SILENT_INPUTS = new Set(['button', 'file', 'hidden', 'image', 'password', 'reset', 'submit']);

const MAX_GRAPHIC_LABEL_CHARS = 600;
/** A title is repeated each time its section continues, so the repeats are cut short. */
const MAX_CONTINUED_TITLE_CHARS = 120;
/** Deeper list levels keep this indent, so output cannot outgrow the HTML it came from. */
const MAX_LIST_INDENT = 8;
/** Mark a cell border and a kept space until a line is written. Unicode noncharacters: never text. */
const CELL = '\uFDD0';
const KEPT_SPACE = '\uFDD1';
/** Malformed tags each cost a scan to the end of the file, so stop parsing after this many. */
const MAX_MALFORMED_TAGS = 64;
const MAX_UNCLOSED_PER_TAG = 3;
/** Total skip-ahead work allowed, as a multiple of the document length. Keeps extraction linear. */
const SKIP_BUDGET_FACTOR = 4;

function isHidden(attrs: Map<string, string>, inGraphic = false): boolean {
  if (attrs.has('hidden')) return true;
  // Inside SVG these are plain attributes; on HTML elements they do nothing.
  if (inGraphic && /^\s*none\s*$/i.test(attrs.get('display') ?? '')) return true;
  if (inGraphic && /^\s*hidden\s*$/i.test(attrs.get('visibility') ?? '')) return true;
  if (attrs.get('aria-hidden')?.trim().toLowerCase() === 'true') return true;
  const style = attrs.get('style');
  return Boolean(
    style && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(style),
  );
}

function squash(raw: string): string {
  return decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
}

/** Compares headings, ignoring a leading section number such as "01" or "2.". */
function sameTitle(a: string, b: string): boolean {
  const key = (t: string) =>
    t
      .trim()
      .toLowerCase()
      .replace(/^\d{1,2}[.)]?\s+(?=\S)/, '');
  return key(a) === key(b);
}

/** Names what follows a nested section, so it stays findable and never doubles its parent. */
function continued(title: string): string {
  const cut = title.length > MAX_CONTINUED_TITLE_CHARS;
  const short = cut
    ? `${title.slice(0, findPageEnd(title, 0, MAX_CONTINUED_TITLE_CHARS))}…`
    : title;
  return `${short} (continued)`;
}

/** Keeps only link targets an agent can follow: web links and Pharos document or file IDs. */
function linkTarget(href: string | undefined): string | null {
  const target = decodeHtmlEntities(href ?? '').trim();
  return /^(?:https?:\/\/|doc_|file_)\S+$/i.test(target) ? target : null;
}

function isDataScript(attrs: Map<string, string>): boolean {
  return /^application\/(?:[\w.-]+\+)?json$/i.test(attrs.get('type')?.trim() ?? '');
}

function compactJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw));
  } catch {
    return raw.replace(/\s+/g, ' ').trim();
  }
}

/** Index just past the matching close tag, or null when the element is never closed. */
function findElementEnd(
  html: string,
  fromIdx: number,
  tagName: string,
  limit: number,
): { contentEnd: number; closeEnd: number } | null {
  if (tagName === 'textarea') {
    const end = findRawTextClose(html, fromIdx, tagName);
    return end.contentEnd < limit ? end : null;
  }
  let depth = 1;
  let malformed = 0;
  let i = fromIdx;
  while (i < limit) {
    const lt = html.indexOf('<', i);
    if (lt === -1 || lt >= limit) return null;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (html.charCodeAt(lt + 1) === 47 /* '/' */) {
      const gt = html.indexOf('>', lt + 2);
      if (gt === -1) return null;
      if (
        html
          .slice(lt + 2, gt)
          .trim()
          .toLowerCase() === tagName
      ) {
        depth--;
        if (depth === 0) return { contentEnd: lt, closeEnd: gt + 1 };
      }
      i = gt + 1;
      continue;
    }
    const tag = parseOpenTag(html, lt);
    if (!tag) {
      i = lt + 1;
      if (/[a-z]/i.test(html[i] ?? '') && ++malformed > MAX_MALFORMED_TAGS) return null;
      continue;
    }
    i = tag.endIndex;
    if (tag.tagName === 'script' || tag.tagName === 'style' || tag.tagName === 'textarea') {
      if (!tag.selfClosing) i = findRawTextClose(html, i, tag.tagName).closeEnd;
    } else if (tag.tagName === tagName && !tag.selfClosing) {
      depth++;
    }
  }
  return null;
}

/** Emphasis inside a word is not a word break: <b>Lease</b>.pdf */
function wordsOf(fragment: string): string {
  return squash(
    extractVisibleTextFromHtml(fragment.replace(/<\/?(?:strong|em|b|i|code|mark)>/gi, '')),
  );
}

/** Visible words of a small fragment, such as a button or a graphic, without its hidden parts. */
function visibleText(fragment: string): string {
  if (!/hidden|display/i.test(fragment)) return wordsOf(fragment);
  const kept: string[] = [];
  let budget = fragment.length * SKIP_BUDGET_FACTOR;
  let from = 0;
  let i = 0;
  while (budget > 0) {
    const lt = fragment.indexOf('<', i);
    if (lt === -1) break;
    const tag = parseOpenTag(fragment, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    i = tag.endIndex;
    if (tag.selfClosing || VOID_TAGS.has(tag.tagName) || !isHidden(tag.attrs, true)) continue;
    const end = findElementEnd(fragment, i, tag.tagName, fragment.length);
    budget -= (end?.closeEnd ?? fragment.length) - i;
    if (!end) continue;
    kept.push(fragment.slice(from, lt));
    from = i = end.closeEnd;
  }
  kept.push(fragment.slice(from));
  return wordsOf(kept.join(' '));
}

function fieldName(attrs: Map<string, string>): string {
  return decodeHtmlEntities(attrs.get('data-field') ?? '');
}

function savedValue(fields: SavedFieldValues, name: string): string | boolean | undefined {
  // The viewer ignores fields with an invalid name, so a near match must not borrow an answer.
  return isValidDocumentFieldKey(name) && Object.hasOwn(fields, name)
    ? fields[name]!.value
    : undefined;
}

/** Follows the report viewer: a saved value of the wrong type leaves the HTML default in place. */
function renderInput(attrs: Map<string, string>, fields: SavedFieldValues): string {
  const name = fieldName(attrs);
  const type = (attrs.get('type') || 'text').toLowerCase();
  if (!name.trim() || SILENT_INPUTS.has(type)) return '';
  // Only these four kinds can be saved in Pharos.
  const saved = /^(?:text|date|checkbox|radio)$/.test(type) ? savedValue(fields, name) : undefined;
  if (type === 'checkbox') {
    const on = typeof saved === 'boolean' ? saved : attrs.has('checked');
    return `[${on ? 'x' : ' '}] {${name}} `;
  }
  if (type === 'radio') {
    const option = decodeHtmlEntities(attrs.get('value') ?? 'on');
    const on = typeof saved === 'string' ? saved === option : attrs.has('checked');
    return `(${on ? 'x' : ' '}) {${name}=${option}} `;
  }
  return renderValue(name, saved, decodeHtmlEntities(attrs.get('value') ?? ''));
}

/** One line per answer: line breaks, tabs and backslashes are written as \n, \t and \\. */
function renderValue(name: string, saved: string | boolean | undefined, initial: string): string {
  const text = (typeof saved === 'string' ? saved : initial.trim())
    .replaceAll('\\', '\\\\')
    .replace(/\r\n?|\n/g, '\\n')
    .replaceAll('\t', '\\t')
    .replace(/\s/g, KEPT_SPACE);
  return ` {${name}: ${/^\uFDD1*$/.test(text) ? '(empty)' : text}} `;
}

/**
 * Single-pass, DOM-free conversion of a visual report into titled text sections.
 *
 * Kept: headings, lists, tables, saved form values, links, cited file IDs, chart and diagram data,
 * and labels inside graphics. Dropped: styles, scripts, navigation and hidden elements.
 */
export function extractReportSections(html: string, fields: SavedFieldValues = {}): TextSection[] {
  // Reports are split at data-section elements a reader can see; without any, at their h2 headings.
  return extractSections(html, fields, true) ?? extractSections(html, fields, false)!;
}

/** Null when `splitByAttr` is set and the report has no visible data-section element. */
function extractSections(
  html: string,
  fields: SavedFieldValues,
  splitByAttr: boolean,
): TextSection[] | null {
  const len = html.length;
  const sections: TextSection[] = [];
  let sawSection = false;
  /**
   * The viewer's rule (report-diff.ts): data-section on a heading runs until the next section, and
   * on any other element until that element closes. `holders` finds the element a close tag ends.
   */
  type Holder = { title: string; nested: number; closed: boolean };
  const open: Holder[] = [];
  const holders = new Map<string, Holder[]>();
  let headingAnchored = false;
  /** Where the h2 being read as a section title ends, or -1. Its form fields go to the body. */
  let headingEnd = -1;
  let headingFields: string[] = [];
  let boardSeen = false;
  /** The span being read is a section number, as the kit and the examples write it. */
  let badgeSpan = false;

  let title: string | null = null;
  let isContinued = false;
  let lines: string[] = [];
  let inline: string[] = [];
  let prefix = '';
  let preDepth = 0;
  /** Inside a table cell, blocks and line breaks stay on the row's single line. */
  let inCell = false;
  let figureKind: string | null = null;
  const listCounters: Array<number | null> = [];
  const anchors: Array<string | null> = [];
  let malformed = 0;
  let skipBudget = len * SKIP_BUDGET_FACTOR;
  const unclosed = new Map<string, number>();

  const closeSection = () => {
    flush();
    const text = lines.join('\n').trim();
    if (text || (title && !isContinued)) sections.push({ title, text });
    lines = [];
  };
  const flush = () => {
    const raw = inline.join('');
    inline = [];
    let text = preDepth > 0 ? raw.trimEnd() : raw.replace(/\s+/g, ' ').trim();
    if (text.endsWith(CELL)) text = text.slice(0, -1).trimEnd();
    if (!text) return;
    text = text.replaceAll(CELL, '|').replaceAll(KEPT_SPACE, ' ');
    // The section title usually repeats as its first heading; print it once.
    if (prefix.startsWith('#') && title && lines.length === 0 && sameTitle(text, title)) return;
    lines.push(preDepth > 0 ? text : prefix + text);
    prefix = '';
  };
  /** Content that is not plain words, such as a form field, never becomes part of a title. */
  const put = (text: string) => {
    if (headingEnd >= 0) headingFields.push(text);
    else inline.push(text);
  };
  const endHeading = () => {
    const found = squash(inline.join(''));
    inline = [];
    // Like the viewer, a heading without words does not start a section.
    if (found) {
      closeSection();
      title = found;
      isContinued = false;
    }
    inline = headingFields;
    headingFields = [];
    headingEnd = -1;
    flush();
  };
  const block = (text: string) => {
    if (headingEnd >= 0) {
      put(` ${text} `);
      return;
    }
    flush();
    lines.push(text);
  };
  const skip = (tag: ParsedOpenTag): { contentEnd: number; closeEnd: number } | null => {
    if (tag.selfClosing || VOID_TAGS.has(tag.tagName) || skipBudget <= 0) return null;
    // One unclosed element means its later siblings are almost surely unclosed too.
    if ((unclosed.get(tag.tagName) ?? 0) >= MAX_UNCLOSED_PER_TAG) return null;
    const limit = Math.min(len, tag.endIndex + skipBudget);
    const end = findElementEnd(html, tag.endIndex, tag.tagName, limit);
    skipBudget -= (end?.closeEnd ?? limit) - tag.endIndex;
    if (!end) unclosed.set(tag.tagName, (unclosed.get(tag.tagName) ?? 0) + 1);
    return end;
  };

  let i = 0;
  while (i < len) {
    if (headingEnd >= 0 && i >= headingEnd) endHeading();
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      inline.push(decodeHtmlEntities(html.slice(i)));
      break;
    }
    if (lt > i) inline.push(decodeHtmlEntities(html.slice(i, lt)));

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    const next = html.charCodeAt(lt + 1);
    if (next === 33 /* '!' */ || next === 63 /* '?' */) {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    if (next === 47 /* '/' */) {
      const gt = html.indexOf('>', lt + 2);
      const name = html
        .slice(lt + 2, gt === -1 ? len : gt)
        .trim()
        .toLowerCase();
      i = gt === -1 ? len : gt + 1;
      if (name === 'td' || name === 'th') {
        inCell = false;
        inline.push(` ${CELL} `);
      } else if (name === 'span' && (headingEnd >= 0 || prefix.startsWith('#'))) {
        // A number badge sits right against the first word; "30" in "30-day" is not one.
        const badge = /^\s*\d{1,3}[.)]?\s*$/.test(inline.at(-1) ?? '');
        if (badge && (badgeSpan || /\p{L}/u.test(html[i] ?? ''))) inline.push(' ');
        badgeSpan = false;
      } else if (name === 'a') {
        const href = anchors.pop();
        if (href) inline.push(`](${href})`);
      } else if (BLOCK_TAGS.has(name) && (headingEnd >= 0 || (inCell && !TABLE_TAGS.has(name)))) {
        inline.push(' ');
      } else if (BLOCK_TAGS.has(name)) {
        inCell = false;
        flush();
        prefix = '';
        if (name === 'pre' && preDepth > 0) {
          preDepth--;
          lines.push('```');
        }
        if (name === 'ul' || name === 'ol') listCounters.pop();
        if (name === 'figure') figureKind = null;
      }
      const holder = holders.get(name)?.at(-1);
      if (holder && holder.nested-- === 0) {
        holders.get(name)!.pop();
        holder.closed = true;
        const wasInside = open.at(-1) === holder;
        while (open.at(-1)?.closed) open.pop();
        if (wasInside && !headingAnchored) {
          closeSection();
          const outer = open.at(-1);
          title = outer ? continued(outer.title) : null;
          isContinued = true;
        }
      }
      continue;
    }

    const tag = parseOpenTag(html, lt);
    if (!tag) {
      if (/[a-z]/i.test(html[lt + 1] ?? '') && ++malformed > MAX_MALFORMED_TAGS) {
        inline.push(html.slice(lt));
        break;
      }
      inline.push('<');
      i = lt + 1;
      continue;
    }
    i = tag.endIndex;
    const { tagName, attrs } = tag;

    if (tagName === 'script' || tagName === 'style') {
      const end = tag.selfClosing
        ? { contentEnd: i, closeEnd: i }
        : findRawTextClose(html, i, tagName);
      const isBoard = isBoardScriptTag(attrs);
      if (tagName === 'script' && isDataScript(attrs) && (figureKind || (isBoard && !boardSeen))) {
        if (!figureKind) boardSeen = true;
        block(`[${figureKind ?? 'board'} data] ${compactJson(html.slice(i, end.contentEnd))}`);
        figureKind = null;
      }
      i = end.closeEnd;
      continue;
    }

    const isSource = attrs.has('data-file-id') || attrs.has('data-item-id');
    // A button in a heading holds the heading's words; any other one is a control such as a filter.
    const isControl =
      tagName === 'button' && !isSource && headingEnd < 0 && !prefix.startsWith('#');
    if (SKIPPED_TAGS.has(tagName) || isHidden(attrs, tagName === 'svg') || isControl) {
      const end = skip(tag);
      if (end && tagName === 'head' && !boardSeen) {
        const board = extractBoardBlockFromHtml(html.slice(i, end.contentEnd));
        if (board) {
          boardSeen = true;
          block(`[board data] ${compactJson(board)}`);
        }
      }
      if (end) i = end.closeEnd;
      continue;
    }

    const isSection = splitByAttr && Boolean(squash(attrs.get('data-section') ?? ''));
    const isVoid = tag.selfClosing || VOID_TAGS.has(tagName);
    const isHolder = isSection && !HEADING_PREFIX[tagName];
    if (!isVoid && !isHolder) {
      const holder = holders.get(tagName)?.at(-1);
      if (holder) holder.nested++;
    }
    if (isSection) {
      closeSection();
      sawSection = true;
      title = squash(attrs.get('data-section')!);
      isContinued = false;
      headingAnchored = !isHolder;
      if (isHolder) {
        const holder = { title, nested: 0, closed: false };
        open.push(holder);
        if (!isVoid) {
          if (!holders.has(tagName)) holders.set(tagName, []);
          holders.get(tagName)!.push(holder);
        }
      }
    } else if (!splitByAttr && tagName === 'h2' && headingEnd < 0) {
      const end = skip(tag);
      if (end) {
        flush();
        prefix = '';
        headingEnd = end.contentEnd;
        continue;
      }
    }

    if (attrs.has('data-pharos-impulse')) {
      // Its own close tag may end a section, so it is still read.
      const end = skip(tag);
      block('[video walkthrough, not included]');
      if (end) i = end.contentEnd;
      continue;
    }

    if (tagName === 'span') badgeSpan = /(?:^|\s)(?:n|sec-num)(?:\s|$)/.test(attrs.get('class') ?? '');
    for (const attr of DATA_FIGURE_ATTRS) {
      const kind = attrs.get(attr);
      if (kind !== undefined)
        figureKind = `${attr.slice('data-pharos-'.length)}${kind ? ` (${kind})` : ''}`;
    }

    switch (tagName) {
      case 'br':
        if (preDepth > 0) inline.push('\n');
        else if (inCell || headingEnd >= 0) inline.push(' ');
        else {
          const keep = prefix;
          flush();
          prefix = keep.startsWith('#') ? keep : '';
        }
        continue;
      case 'svg': {
        const end = skip(tag);
        const inner = end ? html.slice(i, end.contentEnd) : '';
        const label = squash(attrs.get('aria-label') ?? '');
        const words = visibleText(inner);
        const all = [label, words === label ? '' : words].filter(Boolean).join(': ');
        if (all) {
          const cut = all.length > MAX_GRAPHIC_LABEL_CHARS;
          block(`[graphic] ${cut ? `${all.slice(0, MAX_GRAPHIC_LABEL_CHARS)}…` : all}`);
        }
        // Here and below, stop before the close tag: it may end a section.
        if (end) i = end.contentEnd;
        continue;
      }
      case 'img': {
        const alt = squash(attrs.get('alt') ?? '');
        if (alt) put(` [image: ${alt}] `);
        continue;
      }
      case 'video':
      case 'audio':
      case 'iframe': {
        const label = squash(attrs.get('aria-label') ?? attrs.get('title') ?? '');
        put(` [${tagName}${label ? `: ${label}` : ''}] `);
        const end = skip(tag);
        if (end) i = end.contentEnd;
        continue;
      }
      case 'input':
        put(renderInput(attrs, fields));
        continue;
      case 'textarea': {
        const end = findRawTextClose(html, i, 'textarea');
        const name = fieldName(attrs);
        const initial = decodeHtmlEntities(html.slice(i, end.contentEnd));
        if (name.trim()) put(renderValue(name, savedValue(fields, name), initial));
        i = end.contentEnd;
        continue;
      }
      case 'select': {
        const end = skip(tag);
        const name = fieldName(attrs);
        if (name.trim()) put(renderValue(name, savedValue(fields, name), ''));
        if (end) i = end.contentEnd;
        continue;
      }
      case 'a': {
        if (tag.selfClosing) continue;
        const href = headingEnd >= 0 ? null : linkTarget(attrs.get('href'));
        anchors.push(href);
        if (href) inline.push('[');
        continue;
      }
      case 'button': {
        if (!isSource) break;
        const ref = attrs.get('data-file-id') ?? attrs.get('data-item-id');
        const end = skip(tag);
        const label = end ? visibleText(html.slice(i, end.contentEnd)) : '';
        if (headingEnd >= 0) inline.push(label);
        put(` [${label || 'source'}](${ref}) `);
        if (end) i = end.contentEnd;
        continue;
      }
      default:
        break;
    }

    if (tagName === 'td' || tagName === 'th') inCell = !tag.selfClosing;
    if (!BLOCK_TAGS.has(tagName)) continue;
    if (headingEnd >= 0 || (inCell && !TABLE_TAGS.has(tagName))) {
      inline.push(' ');
      continue;
    }
    inCell = false;
    flush();
    if (tagName === 'pre' && !tag.selfClosing) {
      lines.push('```');
      preDepth++;
    } else if (tagName === 'ul' || tagName === 'ol') {
      listCounters.push(tagName === 'ol' ? 0 : null);
    } else if (tagName === 'li') {
      const depth = Math.max(0, listCounters.length - 1);
      const count = listCounters[depth];
      if (typeof count === 'number') listCounters[depth] = count + 1;
      prefix = `${'  '.repeat(Math.min(depth, MAX_LIST_INDENT))}${typeof count === 'number' ? `${count + 1}.` : '-'} `;
    } else if (HEADING_PREFIX[tagName]) {
      prefix = HEADING_PREFIX[tagName];
    }
  }
  if (headingEnd >= 0) endHeading();
  closeSection();
  return splitByAttr && !sawSection ? null : sections;
}

/** Drops a closing `##` run. Index-based: an end-anchored regex is quadratic on long blank runs. */
function stripClosingHashes(heading: string): string {
  const text = heading.trimEnd();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  const closed = end < text.length && (text[end - 1] === ' ' || text[end - 1] === '\t');
  return closed ? text.slice(0, end).trimEnd() : text;
}

/** Splits Markdown at level 1 and 2 headings, ignoring `#` lines inside code fences. */
export function splitMarkdownSections(text: string): TextSection[] {
  const sections: TextSection[] = [];
  let title: string | null = null;
  let lines: string[] = [];
  let fence: string | null = null;
  const close = () => {
    // Blank lines go, but the first line keeps its indent: in Markdown that can mean code.
    const body = lines
      .join('\n')
      .replace(/^(?:[ \t]*\n)+/, '')
      .trimEnd();
    if (body || title) sections.push({ title, text: body });
    lines = [];
  };
  for (const line of text.split('\n')) {
    const found = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (found) {
      const mark = found[1]!;
      const rest = line.slice(found[0].length);
      // A closing fence stands alone; an opening ``` line cannot have another ` after it.
      if (!fence) fence = mark[0] === '`' && rest.includes('`') ? null : mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && !rest.trim()) fence = null;
    }
    const heading = fence ? null : /^#{1,2}[ \t]+(\S.*)$/s.exec(line);
    if (heading) {
      close();
      title = stripClosingHashes(heading[1]!);
    } else {
      lines.push(line);
    }
  }
  close();
  return sections;
}

export function renderSection(section: TextSection): string {
  if (!section.title) return section.text;
  return section.text ? `## ${section.title}\n${section.text}` : `## ${section.title}`;
}

/**
 * Picks a page end at or before `start + maxChars`, preferring a line break and never splitting
 * a surrogate pair. Always advances by at least one character.
 */
export function findPageEnd(text: string, start: number, maxChars: number): number {
  const hardEnd = start + maxChars;
  if (hardEnd >= text.length) return text.length;
  const newline = text.lastIndexOf('\n', hardEnd - 1);
  if (newline >= start + Math.floor(maxChars * 0.7)) return newline + 1;
  const code = text.charCodeAt(hardEnd - 1);
  const splitsPair = code >= 0xd800 && code <= 0xdbff;
  return splitsPair && hardEnd - 1 > start ? hardEnd - 1 : hardEnd;
}
