import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MAX_SEARCH_QUERY_CHARS,
  SEARCH_RESULT_KINDS,
  type SearchResult,
  type SearchResultKind,
  type SearchWorkspaceInput,
  type SearchWorkspaceResponse,
} from '@pharos/schema';

export interface SearchableProject {
  id: string;
  name: string;
  slug: string;
  category: string;
  sectionName?: string;
  summary: string;
  goal: string;
  status?: string;
  archivedAt?: string;
  updatedAt: string;
}

export interface SearchableDocument {
  id: string;
  projectId: string;
  folder: string;
  title: string;
  summary: string;
  takeaway: string;
  /** Pre-extracted visible plain text from report HTML (cached by PharosStore). */
  visibleText?: string;
  /** Pre-lowercased `visibleText` (avoids repeated lowercasing on warm searches). */
  visibleTextLower?: string;
  /** Raw HTML fallback when caller did not pre-extract `visibleText`. */
  html?: string;
  comments: readonly string[];
  archivedAt?: string;
  updatedAt: string;
}

export interface SearchableItem {
  id: string;
  projectId: string;
  title: string;
  status?: string;
  summary: string;
  doneWhen?: string;
  outcomes: readonly string[];
  assignee?: string;
  reviewers: readonly string[];
  comments: readonly string[];
  archivedAt?: string;
  updatedAt: string;
}

export interface SearchableDecision {
  id: string;
  projectId: string;
  title: string;
  status?: string;
  context: string;
  ownerNote?: string;
  options: readonly { label: string; summary: string; tradeoff?: string }[];
  comments: readonly string[];
  updatedAt: string;
}

export interface SearchableFile {
  id: string;
  projectId: string;
  name: string;
  folder: string;
  fileType: string;
  mimeType?: string;
  location?: string;
  summary: string;
  previewTexts: readonly string[];
  updatedAt: string;
}

export interface SearchableCorpus {
  projectMetaById: ReadonlyMap<string, { name: string; archived: boolean }>;
  projects: readonly SearchableProject[];
  documents: readonly SearchableDocument[];
  items: readonly SearchableItem[];
  decisions: readonly SearchableDecision[];
  files: readonly SearchableFile[];
}

export interface CachedDocumentText {
  updatedAt: string;
  htmlBytes: number;
  text: string;
  textLower: string;
}

const DEFAULT_CACHE_MAX_ENTRIES = 10_000;
const DEFAULT_CACHE_MAX_CHARS = 160_000_000;

/**
 * Bounded LRU cache of extracted visible document text, keyed by document ID and validated
 * against `(updatedAt, htmlBytes)`. Avoids re-reading and re-parsing unchanged report HTML
 * across searches while staying memory-bounded.
 */
export class DocumentTextCache {
  private readonly entries = new Map<string, CachedDocumentText>();
  private totalChars = 0;
  private readonly maxEntries: number;
  private readonly maxChars: number;

  constructor(maxEntries = DEFAULT_CACHE_MAX_ENTRIES, maxChars = DEFAULT_CACHE_MAX_CHARS) {
    this.maxEntries = maxEntries;
    this.maxChars = maxChars;
  }

  get(docId: string, updatedAt: string, htmlBytes: number): CachedDocumentText | undefined {
    const entry = this.entries.get(docId);
    if (!entry) return undefined;
    if (entry.updatedAt !== updatedAt || entry.htmlBytes !== htmlBytes) {
      this.delete(docId);
      return undefined;
    }
    this.entries.delete(docId);
    this.entries.set(docId, entry);
    return entry;
  }

  set(docId: string, updatedAt: string, htmlBytes: number, html: string): CachedDocumentText {
    this.delete(docId);
    const text = extractVisibleTextFromHtml(html);
    const textLower = text.toLowerCase();
    const entry: CachedDocumentText = { updatedAt, htmlBytes, text, textLower };
    const entryChars = text.length + textLower.length;

    if (entryChars <= this.maxChars) {
      while (
        this.entries.size >= this.maxEntries ||
        (this.totalChars + entryChars > this.maxChars && this.entries.size > 0)
      ) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        this.delete(oldestKey);
      }
      this.entries.set(docId, entry);
      this.totalChars += entryChars;
    }
    return entry;
  }

  delete(docId: string): void {
    const prev = this.entries.get(docId);
    if (!prev) return;
    this.entries.delete(docId);
    this.totalChars -= prev.text.length + prev.textLower.length;
  }

  clear(): void {
    this.entries.clear();
    this.totalChars = 0;
  }

  get size(): number {
    return this.entries.size;
  }
}

const SEARCH_RESULT_KIND_SET: ReadonlySet<string> = new Set(SEARCH_RESULT_KINDS);

const KIND_ORDER: Record<SearchResultKind, number> = {
  project: 0,
  document: 1,
  item: 2,
  decision: 3,
  file: 4,
};

const MAX_SEARCH_TERMS = 20;
const MAX_SNIPPET_CHARS = 180;
const MAX_OCCURRENCE_CHECKS = 50;
const MIN_ID_PREFIX_LEN = 4;

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const NEEDS_WHITESPACE_COLLAPSE_RE = /[\r\n\t]| {2}/;
const LEADING_QUOTE_RE = /^["'“”‘’]+/;
const TRAILING_PROSE_PUNCT_RE = /(["'“”‘’,.;:!?]+)$/;

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
};

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameDelimiterCode(code: number): boolean {
  return (
    code === 0 ||
    code === 62 || // '>'
    code === 47 || // '/'
    code === 32 || // ' '
    code === 9 || // '\t'
    code === 10 || // '\n'
    code === 13 || // '\r'
    code === 12 // '\f'
  );
}

function isTagNameDelimiter(ch: string | undefined): boolean {
  return isTagNameDelimiterCode(ch ? ch.charCodeAt(0) : 0);
}

function startsWithAsciiCI(str: string, pos: number, lowerTarget: string): boolean {
  const tLen = lowerTarget.length;
  if (pos + tLen > str.length) return false;
  for (let i = 0; i < tLen; i++) {
    let c = str.charCodeAt(pos + i);
    if (c >= 65 && c <= 90) c |= 32;
    if (c !== lowerTarget.charCodeAt(i)) return false;
  }
  return true;
}

function matchSkipTagName(html: string, nameStart: number, nameLen: number): string | null {
  if (nameLen < 3 || nameLen > 8) return null;
  let first = html.charCodeAt(nameStart);
  if (first >= 65 && first <= 90) first |= 32;
  if (first === 115) {
    // 's': svg (3), style (5), script (6)
    if (nameLen === 3 && startsWithAsciiCI(html, nameStart, 'svg')) return 'svg';
    if (nameLen === 5 && startsWithAsciiCI(html, nameStart, 'style')) return 'style';
    if (nameLen === 6 && startsWithAsciiCI(html, nameStart, 'script')) return 'script';
  } else if (first === 104 && nameLen === 4 && startsWithAsciiCI(html, nameStart, 'head')) {
    return 'head';
  } else if (first === 110 && nameLen === 8 && startsWithAsciiCI(html, nameStart, 'noscript')) {
    return 'noscript';
  }
  return null;
}

function findTagEnd(html: string, start: number): number {
  let quote = 0;
  const len = html.length;
  for (let i = start + 1; i < len; i++) {
    const code = html.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      // '"' or "'"
      quote = code;
    } else if (code === 62) {
      // '>'
      return i;
    }
  }
  return -1;
}

function isSelfClosingTag(html: string, start: number, end: number): boolean {
  for (let i = end - 1; i > start; i--) {
    const code = html.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 12) continue;
    return code === 47; // '/'
  }
  return false;
}

function findClosingRawTag(html: string, fromPos: number, lowerTagName: string): number {
  const len = html.length;
  const closeLen = 2 + lowerTagName.length;
  let pos = fromPos;
  while (pos < len) {
    const idx = html.indexOf('</', pos);
    if (idx === -1) return len;
    if (
      startsWithAsciiCI(html, idx + 2, lowerTagName) &&
      isTagNameDelimiter(html[idx + closeLen])
    ) {
      const closeEnd = html.indexOf('>', idx + closeLen);
      return closeEnd === -1 ? len : closeEnd + 1;
    }
    pos = idx + 2;
  }
  return len;
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(
    /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]{2,10}));/g,
    (full, dec?: string, hex?: string, named?: string) => {
      if (named) {
        return NAMED_HTML_ENTITIES[named.toLowerCase()] ?? full;
      }
      const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return full;
      if (code >= 0xd800 && code <= 0xdfff) return ' ';
      if (code < 0x20 || code === 0x7f) return ' ';
      return String.fromCodePoint(code);
    },
  );
}

/**
 * Single-pass O(n) visible-text extractor for Pharos HTML reports.
 * Strips `<head>`, `<style>`, `<script>`, `<svg>`, `<noscript>`, HTML comments, and tags
 * without backtracking regexes or full-string lowercasing, then decodes HTML entities
 * and collapses whitespace.
 */
export function extractVisibleTextFromHtml(html: string): string {
  if (!html) return '';
  const len = html.length;
  const parts: string[] = [];
  let textStart = 0;
  let i = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      parts.push(html.slice(textStart, end));
    }
  };

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      flushText(len);
      break;
    }

    // HTML comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      flushText(lt);
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) {
        textStart = len;
        break;
      }
      i = end + 3;
      textStart = i;
      continue;
    }

    const nextCode = lt + 1 < len ? html.charCodeAt(lt + 1) : 0;
    const isTagLike =
      isAsciiLetter(nextCode) ||
      nextCode === 47 || // '/'
      nextCode === 33 || // '!'
      nextCode === 63; // '?'

    if (!isTagLike) {
      // Literal '<' in text (e.g. "x < 5")
      i = lt + 1;
      continue;
    }

    flushText(lt);

    // Match skip-block tag names without allocating slices for ordinary HTML tags
    let skipTag: string | null = null;
    if (isAsciiLetter(nextCode)) {
      let nameEnd = lt + 1;
      while (nameEnd < len) {
        const c = html.charCodeAt(nameEnd);
        if (
          (c >= 97 && c <= 122) ||
          (c >= 65 && c <= 90) ||
          (c >= 48 && c <= 57) ||
          c === 45
        ) {
          nameEnd += 1;
        } else {
          break;
        }
      }
      if (isTagNameDelimiterCode(nameEnd < len ? html.charCodeAt(nameEnd) : 0)) {
        skipTag = matchSkipTagName(html, lt + 1, nameEnd - (lt + 1));
      }
    }

    const openEnd = findTagEnd(html, lt);
    if (openEnd === -1) {
      textStart = len;
      break;
    }

    const selfClosing = isSelfClosingTag(html, lt, openEnd);

    if (!selfClosing && skipTag) {
      if (skipTag === 'svg') {
        let depth = 1;
        let pos = openEnd + 1;
        while (depth > 0 && pos < len) {
          const nextLt = html.indexOf('<', pos);
          if (nextLt === -1) {
            pos = len;
            break;
          }
          if (startsWithAsciiCI(html, nextLt, '</svg') && isTagNameDelimiter(html[nextLt + 5])) {
            const closeEnd = html.indexOf('>', nextLt + 5);
            if (closeEnd === -1) {
              pos = len;
              break;
            }
            depth -= 1;
            pos = closeEnd + 1;
          } else if (
            startsWithAsciiCI(html, nextLt, '<svg') &&
            isTagNameDelimiter(html[nextLt + 4])
          ) {
            const nestedEnd = findTagEnd(html, nextLt);
            if (nestedEnd === -1) {
              pos = len;
              break;
            }
            if (!isSelfClosingTag(html, nextLt, nestedEnd)) {
              depth += 1;
            }
            pos = nestedEnd + 1;
          } else {
            pos = nextLt + 1;
          }
        }
        i = pos;
      } else {
        i = findClosingRawTag(html, openEnd + 1, skipTag);
      }
      textStart = i;
      continue;
    }

    i = openEnd + 1;
    textStart = i;
  }

  return decodeHtmlEntities(parts.join(' ')).replace(/\s+/g, ' ').trim();
}

export type ParsedSearchParamsResult =
  | { ok: true; value: SearchWorkspaceInput }
  | { ok: false; error: string };

/**
 * Parses and validates `GET /api/search` query parameters cleanly without throwing.
 * - `q` is required (trimmed non-empty, max 200 chars).
 * - `projectId` is optional (project ID or slug).
 * - `kinds` is an optional comma-separated (or repeated) subset of `project,document,item,decision,file`.
 * - `includeArchived` accepts `true`/`1` or `false`/`0` (default `false`).
 * - `limit` accepts a positive integer (default `30`, safely capped at `100`).
 */
export function parseSearchQueryParams(searchParams: URLSearchParams): ParsedSearchParamsResult {
  const q = (searchParams.get('q') ?? '').trim();
  if (!q) {
    return { ok: false, error: 'Query parameter "q" is required' };
  }
  if (q.length > MAX_SEARCH_QUERY_CHARS) {
    return {
      ok: false,
      error: `Query parameter "q" must be at most ${MAX_SEARCH_QUERY_CHARS} characters`,
    };
  }

  const projectId = searchParams.get('projectId')?.trim() || undefined;

  let kinds: SearchResultKind[] | undefined;
  const rawKindsValues = searchParams
    .getAll('kinds')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  if (rawKindsValues.length > 0) {
    const parsedKinds: SearchResultKind[] = [];
    const seen = new Set<SearchResultKind>();
    for (const part of rawKindsValues.join(',').split(',')) {
      const normalized = part.trim().toLowerCase();
      if (!normalized) continue;
      if (!SEARCH_RESULT_KIND_SET.has(normalized)) {
        return {
          ok: false,
          error: `Invalid search kind "${part.trim()}"; expected one of: ${SEARCH_RESULT_KINDS.join(', ')}`,
        };
      }
      const kind = normalized as SearchResultKind;
      if (!seen.has(kind)) {
        seen.add(kind);
        parsedKinds.push(kind);
      }
    }
    if (parsedKinds.length === 0) {
      return {
        ok: false,
        error: `Invalid kinds parameter; expected a comma-separated subset of: ${SEARCH_RESULT_KINDS.join(', ')}`,
      };
    }
    kinds = parsedKinds;
  }

  let includeArchived = false;
  const rawIncludeArchived = searchParams.get('includeArchived');
  if (rawIncludeArchived !== null && rawIncludeArchived.trim() !== '') {
    const norm = rawIncludeArchived.trim().toLowerCase();
    if (norm === '1' || norm === 'true') {
      includeArchived = true;
    } else if (norm === '0' || norm === 'false') {
      includeArchived = false;
    } else {
      return {
        ok: false,
        error: 'Invalid includeArchived parameter; expected true, false, 1, or 0',
      };
    }
  }

  let limit = DEFAULT_SEARCH_LIMIT;
  const rawLimit = searchParams.get('limit');
  if (rawLimit !== null && rawLimit.trim() !== '') {
    const trimmedLimit = rawLimit.trim();
    if (!/^\d+$/.test(trimmedLimit)) {
      return { ok: false, error: 'Invalid limit parameter; expected a positive integer' };
    }
    const parsedLimit = Number.parseInt(trimmedLimit, 10);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
      return { ok: false, error: 'Invalid limit parameter; expected a positive integer' };
    }
    limit = Math.min(MAX_SEARCH_LIMIT, parsedLimit);
  }

  let state: 'open' | 'done' | undefined;
  const rawState = searchParams.get('state');
  if (rawState !== null && rawState.trim() !== '') {
    const norm = rawState.trim().toLowerCase();
    if (norm === 'open' || norm === 'done') {
      state = norm;
    } else {
      return { ok: false, error: 'Invalid state parameter; expected open or done' };
    }
  }

  let updatedAfter: string | undefined;
  const rawUpdatedAfter = searchParams.get('updatedAfter');
  if (rawUpdatedAfter !== null && rawUpdatedAfter.trim() !== '') {
    const trimmedAfter = rawUpdatedAfter.trim();
    if (!Number.isFinite(Date.parse(trimmedAfter))) {
      return { ok: false, error: 'Invalid updatedAfter parameter; expected an ISO date string' };
    }
    updatedAfter = trimmedAfter;
  }

  return {
    ok: true,
    value: {
      q,
      ...(projectId ? { projectId } : {}),
      ...(kinds ? { kinds } : {}),
      ...(state ? { state } : {}),
      ...(updatedAfter ? { updatedAfter } : {}),
      includeArchived,
      limit,
    },
  };
}

function normalizeWhitespace(raw: string): string {
  if (!raw) return '';
  if (!NEEDS_WHITESPACE_COLLAPSE_RE.test(raw)) {
    return raw.trim();
  }
  return raw.replace(/\s+/g, ' ').trim();
}

interface TextField {
  text: string;
  lower: string;
}

function toTextFields(values: readonly (string | undefined | null)[]): TextField[] {
  const out: TextField[] = [];
  for (const v of values) {
    if (!v) continue;
    const cleaned = normalizeWhitespace(v);
    if (cleaned) out.push({ text: cleaned, lower: cleaned.toLowerCase() });
  }
  return out;
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && WORD_CHAR_RE.test(ch));
}

function stripEdgePunctuation(rawTerm: string): string {
  let token = rawTerm.replace(LEADING_QUOTE_RE, '');
  const trailing = TRAILING_PROSE_PUNCT_RE.exec(token);
  if (trailing) {
    const stem = token.slice(0, trailing.index);
    // Only strip trailing prose punctuation after a word char so technical tokens like "(a|b)+[0-9]?" stay intact
    if (stem.length > 0 && isWordChar(stem[stem.length - 1])) {
      token = stem;
    }
  }
  return token || rawTerm;
}

function tokenizeQuery(query: string): { phraseLower: string; terms: string[] } {
  const normalized = normalizeWhitespace(query).toLowerCase();
  const ordered: string[] = [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of normalized.split(' ')) {
    if (!part) continue;
    const cleaned = stripEdgePunctuation(part);
    if (!cleaned) continue;
    ordered.push(cleaned);
    if (!seen.has(cleaned) && terms.length < MAX_SEARCH_TERMS) {
      seen.add(cleaned);
      terms.push(cleaned);
    }
  }
  return { phraseLower: ordered.join(' '), terms };
}

/**
 * Matches an entity ID only on exact full match or a meaningful prefix (>= 4 chars and
 * extending past any type prefix like `itm_`, `doc_`, `prj_`, `dec_`, `file_`) so short
 * queries like "itm", "doc", "file", or "1" never flood results with internal ID hits.
 */
function matchesEntityId(idLower: string, term: string): boolean {
  if (idLower === term) return true;
  if (term.length < MIN_ID_PREFIX_LEN) return false;
  if (!idLower.startsWith(term)) return false;
  const sepIdx = idLower.indexOf('_');
  if (sepIdx !== -1 && term.length <= sepIdx + 1) return false;
  return true;
}

type TermMatchKind = 'whole' | 'prefix' | 'substring';

interface TermHit {
  kind: TermMatchKind;
  index: number;
}

function findBestTermHit(textLower: string, term: string): TermHit | null {
  let pos = textLower.indexOf(term);
  if (pos === -1) return null;

  let best: TermHit = { kind: 'substring', index: pos };
  let checks = 0;
  while (pos !== -1 && checks < MAX_OCCURRENCE_CHECKS) {
    checks += 1;
    const leftBoundary = pos === 0 || !isWordChar(textLower[pos - 1]);
    const rightBoundary =
      pos + term.length >= textLower.length || !isWordChar(textLower[pos + term.length]);
    if (leftBoundary && rightBoundary) {
      return { kind: 'whole', index: pos };
    }
    if (leftBoundary && best.kind === 'substring') {
      best = { kind: 'prefix', index: pos };
    }
    pos = textLower.indexOf(term, pos + 1);
  }
  return best;
}

function termKindRank(kind: TermMatchKind): number {
  return kind === 'whole' ? 3 : kind === 'prefix' ? 2 : 1;
}

/**
 * Maps an index found in `original.toLowerCase()` back to the exact UTF-16 offset in `original`.
 * O(1) fast path when case folding did not change string length (99.99% of inputs); handles
 * length-changing Unicode foldings like Turkish `"İ"` -> `"i\u0307"` cleanly.
 */
function mapLowerIndexToOriginal(original: string, lowerLength: number, lowerIndex: number): number {
  if (original.length === lowerLength || lowerIndex <= 0) {
    return Math.max(0, Math.min(original.length, lowerIndex));
  }
  let lowerPos = 0;
  for (let i = 0; i < original.length; i++) {
    if (lowerPos >= lowerIndex) return i;
    lowerPos += original[i]!.toLowerCase().length;
  }
  return original.length;
}

function buildSnippet(
  text: string,
  lowerLength: number,
  matchLowerIndex: number,
  maxLen = MAX_SNIPPET_CHARS,
): string {
  const clean = normalizeWhitespace(text);
  if (clean.length <= maxLen) return clean;

  const origMatch = mapLowerIndexToOriginal(clean, lowerLength, matchLowerIndex);
  const clampedMatch = Math.max(0, Math.min(clean.length - 1, origMatch));
  let start = Math.max(0, clampedMatch - 50);
  if (start > 0) {
    const nextSpace = clean.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace - start <= 20 && nextSpace < clampedMatch) {
      start = nextSpace + 1;
    }
  }

  const budget = maxLen - (start > 0 ? 1 : 0);
  const end = Math.min(clean.length, start + budget);
  const hasMore = end < clean.length;

  if (hasMore) {
    const slice = clean.slice(start, end - 1);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace > slice.length * 0.65 ? slice.slice(0, lastSpace) : slice;
    const trimmed = cut.replace(/[\s,.;:!?]+$/, '') || cut.trim();
    return `${start > 0 ? '…' : ''}${trimmed}…`;
  }

  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}`;
}

interface SearchCandidate {
  kind: SearchResultKind;
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  tier2: TextField[];
  tier3: TextField[];
  fallbackSnippet: string;
  archived: boolean;
  updatedAt: string;
  routeHint: string;
}

function scoreCandidate(
  candidate: SearchCandidate,
  phraseLower: string,
  terms: readonly string[],
): { score: number; snippet: string } | null {
  const idLower = candidate.id.toLowerCase();
  const titleClean = normalizeWhitespace(candidate.title);
  const titleLower = titleClean.toLowerCase();

  let score = 0;
  let bestSnippetSource: { field: TextField; index: number; priority: number } | null = null;

  const recordSnippet = (field: TextField, index: number, priority: number) => {
    if (!bestSnippetSource || priority > bestSnippetSource.priority) {
      bestSnippetSource = { field, index, priority };
    }
  };

  for (const term of terms) {
    const titleHit = findBestTermHit(titleLower, term);
    if (titleHit) {
      score += titleHit.kind === 'whole' ? 220 : titleHit.kind === 'prefix' ? 160 : 120;
      continue;
    }

    if (matchesEntityId(idLower, term)) {
      score += idLower === term ? 150 : 110;
      continue;
    }

    let bestTier2: { hit: TermHit; field: TextField } | null = null;
    for (const field of candidate.tier2) {
      const hit = findBestTermHit(field.lower, term);
      if (!hit) continue;
      if (!bestTier2 || termKindRank(hit.kind) > termKindRank(bestTier2.hit.kind)) {
        bestTier2 = { hit, field };
        if (hit.kind === 'whole') break;
      }
    }
    if (bestTier2) {
      score +=
        bestTier2.hit.kind === 'whole' ? 75 : bestTier2.hit.kind === 'prefix' ? 55 : 40;
      recordSnippet(bestTier2.field, bestTier2.hit.index, 20);
      continue;
    }

    let bestTier3: { hit: TermHit; field: TextField } | null = null;
    for (const field of candidate.tier3) {
      const hit = findBestTermHit(field.lower, term);
      if (!hit) continue;
      if (!bestTier3 || termKindRank(hit.kind) > termKindRank(bestTier3.hit.kind)) {
        bestTier3 = { hit, field };
        if (hit.kind === 'whole') break;
      }
    }
    if (bestTier3) {
      score +=
        bestTier3.hit.kind === 'whole' ? 30 : bestTier3.hit.kind === 'prefix' ? 20 : 12;
      recordSnippet(bestTier3.field, bestTier3.hit.index, 10);
      continue;
    }

    // Multi-term AND semantics: every term must match at least one field.
    return null;
  }

  // Exact match & full-phrase boosts
  const isMultiTerm = terms.length > 1;
  if (idLower === phraseLower) {
    score += 2000;
  }
  if (titleLower === phraseLower) {
    score += 1500;
  } else if (titleLower.startsWith(phraseLower)) {
    score += 600;
  } else {
    const titlePhrase = findBestTermHit(titleLower, phraseLower);
    if (titlePhrase) {
      score += titlePhrase.kind === 'whole' ? 450 : titlePhrase.kind === 'prefix' ? 400 : 350;
    }
  }

  for (const field of candidate.tier2) {
    const phraseIdx = field.lower.indexOf(phraseLower);
    if (phraseIdx !== -1) {
      score += isMultiTerm ? 220 : 180;
      recordSnippet(field, phraseIdx, 40);
      break;
    }
  }

  for (const field of candidate.tier3) {
    const phraseIdx = field.lower.indexOf(phraseLower);
    if (phraseIdx !== -1) {
      score += isMultiTerm ? 120 : 80;
      recordSnippet(field, phraseIdx, 30);
      break;
    }
  }

  const picked = bestSnippetSource as { field: TextField; index: number; priority: number } | null;
  const fallback = candidate.fallbackSnippet || titleClean;
  const snippet = picked
    ? buildSnippet(picked.field.text, picked.field.lower.length, picked.index)
    : buildSnippet(fallback, fallback.length, 0);

  return { score, snippet };
}

function cmpText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function routeHintForSearchResult(
  kind: SearchResultKind,
  projectId: string,
  id: string,
): string {
  const proj = `/projects/${encodeURIComponent(projectId)}`;
  switch (kind) {
    case 'project':
      return proj;
    case 'document':
      return `${proj}/docs/${encodeURIComponent(id)}`;
    case 'item':
      return `${proj}?task=${encodeURIComponent(id)}`;
    case 'decision':
      return `${proj}?decision=${encodeURIComponent(id)}`;
    case 'file':
      return `${proj}?find=file:${encodeURIComponent(id)}`;
  }
}

export function searchWorkspaceCorpus(
  corpus: SearchableCorpus,
  input: SearchWorkspaceInput,
): SearchWorkspaceResponse {
  const query = normalizeWhitespace(input.q);
  const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, input.limit ?? DEFAULT_SEARCH_LIMIT));
  const includeArchived = Boolean(input.includeArchived);
  const kindSet = new Set<SearchResultKind>(input.kinds ?? SEARCH_RESULT_KINDS);
  const stateFilter = input.state;
  const updatedAfterMs = input.updatedAfter ? Date.parse(input.updatedAfter) : Number.NaN;
  const hasUpdatedAfter = Number.isFinite(updatedAfterMs);
  const passesDate = (iso: string): boolean => {
    if (!hasUpdatedAfter) return true;
    const t = Date.parse(iso);
    return Number.isFinite(t) && t >= updatedAfterMs;
  };
  const { phraseLower, terms } = tokenizeQuery(query);

  if (terms.length === 0) {
    return { query, total: 0, limit, results: [] };
  }

  const results: SearchResult[] = [];
  const evaluate = (candidate: SearchCandidate) => {
    const scored = scoreCandidate(candidate, phraseLower, terms);
    if (!scored) return;
    results.push({
      kind: candidate.kind,
      id: candidate.id,
      projectId: candidate.projectId,
      projectName: candidate.projectName,
      title: candidate.title,
      snippet: scored.snippet,
      score: scored.score,
      archived: candidate.archived,
      updatedAt: candidate.updatedAt,
      routeHint: candidate.routeHint,
    });
  };

  if (kindSet.has('project')) {
    for (const project of corpus.projects) {
      const archived = Boolean(project.archivedAt);
      if (archived && !includeArchived) continue;
      if (!passesDate(project.updatedAt)) continue;
      if (stateFilter) {
        const projState = archived || project.status === 'completed' ? 'done' : 'open';
        if (projState !== stateFilter) continue;
      }
      evaluate({
        kind: 'project',
        id: project.id,
        projectId: project.id,
        projectName: project.name,
        title: project.name,
        tier2: toTextFields([
          project.slug,
          project.category,
          project.sectionName,
          project.summary,
          project.goal,
        ]),
        tier3: [],
        fallbackSnippet: project.summary || project.goal,
        archived,
        updatedAt: project.updatedAt,
        routeHint: routeHintForSearchResult('project', project.id, project.id),
      });
    }
  }

  if (kindSet.has('document') && !stateFilter) {
    for (const doc of corpus.documents) {
      const projMeta = corpus.projectMetaById.get(doc.projectId);
      if (!projMeta) continue;
      const archived = Boolean(doc.archivedAt || projMeta.archived);
      if (archived && !includeArchived) continue;
      if (!passesDate(doc.updatedAt)) continue;
      const visibleText =
        doc.visibleText !== undefined
          ? doc.visibleText
          : doc.html
            ? extractVisibleTextFromHtml(doc.html)
            : '';
      const tier3: TextField[] = [];
      if (visibleText) {
        tier3.push({
          text: visibleText,
          lower: doc.visibleTextLower ?? visibleText.toLowerCase(),
        });
      }
      for (const c of doc.comments) {
        const cleaned = normalizeWhitespace(c);
        if (cleaned) tier3.push({ text: cleaned, lower: cleaned.toLowerCase() });
      }
      evaluate({
        kind: 'document',
        id: doc.id,
        projectId: doc.projectId,
        projectName: projMeta.name,
        title: doc.title,
        tier2: toTextFields([doc.folder, doc.takeaway, doc.summary]),
        tier3,
        fallbackSnippet: doc.takeaway || doc.summary || visibleText,
        archived,
        updatedAt: doc.updatedAt,
        routeHint: routeHintForSearchResult('document', doc.projectId, doc.id),
      });
    }
  }

  if (kindSet.has('item')) {
    for (const item of corpus.items) {
      const projMeta = corpus.projectMetaById.get(item.projectId);
      if (!projMeta) continue;
      const archived = Boolean(item.archivedAt || projMeta.archived);
      if (archived && !includeArchived) continue;
      if (!passesDate(item.updatedAt)) continue;
      if (stateFilter) {
        const itemState = item.status === 'done' ? 'done' : 'open';
        if (itemState !== stateFilter) continue;
      }
      evaluate({
        kind: 'item',
        id: item.id,
        projectId: item.projectId,
        projectName: projMeta.name,
        title: item.title,
        tier2: toTextFields([item.summary, item.doneWhen, item.assignee, ...item.reviewers]),
        tier3: toTextFields([...item.outcomes, ...item.comments]),
        fallbackSnippet: item.summary || item.doneWhen || '',
        archived,
        updatedAt: item.updatedAt,
        routeHint: routeHintForSearchResult('item', item.projectId, item.id),
      });
    }
  }

  if (kindSet.has('decision')) {
    for (const dec of corpus.decisions) {
      const projMeta = corpus.projectMetaById.get(dec.projectId);
      if (!projMeta) continue;
      const archived = projMeta.archived;
      if (archived && !includeArchived) continue;
      if (!passesDate(dec.updatedAt)) continue;
      if (stateFilter) {
        const decState = dec.status === 'open' ? 'open' : 'done';
        if (decState !== stateFilter) continue;
      }
      const optionTexts = dec.options.map((opt) =>
        [opt.label, opt.summary, opt.tradeoff].filter(Boolean).join(' — '),
      );
      evaluate({
        kind: 'decision',
        id: dec.id,
        projectId: dec.projectId,
        projectName: projMeta.name,
        title: dec.title,
        tier2: toTextFields([dec.context, dec.ownerNote]),
        tier3: toTextFields([...optionTexts, ...dec.comments]),
        fallbackSnippet: dec.context,
        archived,
        updatedAt: dec.updatedAt,
        routeHint: routeHintForSearchResult('decision', dec.projectId, dec.id),
      });
    }
  }

  if (kindSet.has('file') && !stateFilter) {
    for (const file of corpus.files) {
      const projMeta = corpus.projectMetaById.get(file.projectId);
      if (!projMeta) continue;
      const archived = projMeta.archived;
      if (archived && !includeArchived) continue;
      if (!passesDate(file.updatedAt)) continue;
      evaluate({
        kind: 'file',
        id: file.id,
        projectId: file.projectId,
        projectName: projMeta.name,
        title: file.name,
        tier2: toTextFields([
          file.folder,
          file.summary,
          file.location,
          file.mimeType,
          file.fileType,
        ]),
        tier3: toTextFields(file.previewTexts),
        fallbackSnippet: file.summary || file.location || file.name,
        archived,
        updatedAt: file.updatedAt,
        routeHint: routeHintForSearchResult('file', file.projectId, file.id),
      });
    }
  }

  results.sort(
    (a, b) =>
      b.score - a.score ||
      cmpText(b.updatedAt, a.updatedAt) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      cmpText(a.id, b.id),
  );

  return {
    query,
    total: results.length,
    limit,
    results: results.slice(0, limit),
  };
}
