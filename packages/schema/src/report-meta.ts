/**
 * Lightweight, DOM-free metadata helpers for visual HTML reports.
 * Shared between `@pharos/server` (slim workspace projections) and `@pharos/web`
 * so hashes and section lists match identically whether full HTML is loaded or omitted.
 */

const MAX_REPORT_SECTIONS = 50;
const MAX_SECTION_TITLE_CHARS = 80;

const STRIP_NON_BODY_RE = /<!--[\s\S]*?-->|<(nav|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const DATA_SECTION_ATTR_RE =
  /\bdata-section\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const H2_ELEMENT_RE = /<h2\b[^>]*>([\s\S]*?)<\/h2>/gi;
const BOARD_SCRIPT_RE =
  /<script\b[^>]*\btype\s*=\s*(?:"application\/pharos-board\+json"|'application\/pharos-board\+json')[^>]*>/i;

const BASIC_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  middot: '·',
};

function decodeBasicEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return BASIC_ENTITIES[lower] ?? full;
  });
}

function cleanSectionTitle(raw: string): string {
  return decodeBasicEntities(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SECTION_TITLE_CHARS);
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
 * prefers `[data-section]` attributes outside `<nav>`, falling back to `<h2>` headings.
 */
export function extractReportSectionTitles(html: string): string[] {
  if (!html) return [];
  const cleaned = html.replace(STRIP_NON_BODY_RE, ' ');

  const fromDataSection: string[] = [];
  DATA_SECTION_ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DATA_SECTION_ATTR_RE.exec(cleaned)) !== null) {
    const title = cleanSectionTitle(m[1] ?? m[2] ?? m[3] ?? '');
    if (!title) continue;
    fromDataSection.push(title);
    if (fromDataSection.length >= MAX_REPORT_SECTIONS) break;
  }
  if (fromDataSection.length > 0) return fromDataSection;

  const fromH2: string[] = [];
  H2_ELEMENT_RE.lastIndex = 0;
  while ((m = H2_ELEMENT_RE.exec(cleaned)) !== null) {
    const innerText = (m[1] ?? '').replace(/<[^>]*>/g, ' ');
    const title = cleanSectionTitle(innerText);
    if (!title) continue;
    fromH2.push(title);
    if (fromH2.length >= MAX_REPORT_SECTIONS) break;
  }
  return fromH2;
}

/** Returns true when a report's HTML embeds a Pharos agent board JSON block. */
export function htmlHasBoardBlock(html: string): boolean {
  return Boolean(html) && BOARD_SCRIPT_RE.test(html);
}
