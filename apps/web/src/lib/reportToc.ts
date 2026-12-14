/** Fill-in fields counted inside one section: shown now, one per field name. */
export interface SectionFieldCount {
  total: number;
  answered: number;
  /** Where the first unanswered field starts, in the report's own coordinates. */
  openTop?: number;
  /** Name of the first unanswered field, so the report can outline it. */
  openKey?: string;
}

export interface ReportSection {
  title: string;
  top: number;
  /** Optional static-order normalized key propagated from the bridge so CSS-hidden duplicate titles never shift TOC markers. */
  titleKey?: string;
  fields?: SectionFieldCount;
}

/** Fill-in fields counted across the whole report, with the names that were counted. */
export interface ReportFieldTotals {
  total: number;
  answered: number;
  keys: string[];
}

export const MAX_COUNTED_FIELDS = 100;
const FIELD_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isCount(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_COUNTED_FIELDS;
}

function parseSectionFieldCount(raw: unknown): SectionFieldCount | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { total, answered, openTop, openKey } = raw as Record<string, unknown>;
  if (!isCount(total) || !isCount(answered) || total === 0 || answered > total) return undefined;
  const out: SectionFieldCount = { total, answered };
  if (
    answered < total &&
    typeof openTop === 'number' &&
    Number.isFinite(openTop) &&
    typeof openKey === 'string' &&
    FIELD_KEY_RE.test(openKey)
  ) {
    out.openTop = openTop;
    out.openKey = openKey;
  }
  return out;
}

/**
 * Validates the report-wide `fields` part of a `pharos:sections` message.
 * Returns `null` when the report has no counted fields or the payload is malformed.
 */
export function parseReportFieldTotals(raw: unknown): ReportFieldTotals | null {
  if (!raw || typeof raw !== 'object') return null;
  const { total, answered, keys } = raw as Record<string, unknown>;
  if (!isCount(total) || !isCount(answered) || total === 0 || answered > total) return null;
  if (!Array.isArray(keys) || keys.length !== total) return null;
  if (!keys.every((k) => typeof k === 'string' && FIELD_KEY_RE.test(k))) return null;
  return { total, answered, keys: keys as string[] };
}

/** "12 of 20 answered": the words behind every fill-in sign. */
export function answeredLabel(answered: number, total: number): string {
  return `${answered} of ${total} answered`;
}

export const MAX_REPORT_SECTIONS = 50;
export const MAX_SECTION_TITLE_CHARS = 80;
export const TOC_SCROLL_OFFSET_PX = 76;
export const TOC_HIGHLIGHT_OFFSET_PX = 92;
/** A jump to a field leaves room above it for its label. */
export const FIELD_SCROLL_OFFSET_PX = 140;

/**
 * Validates and normalizes the `sections` array from a `pharos:sections` postMessage.
 * Returns `null` if the payload shape is invalid or contains non-finite coordinates.
 */
export function parseReportSections(raw: unknown, sectionKeys?: unknown): ReportSection[] | null {
  if (!Array.isArray(raw)) return null;
  const keyList = Array.isArray(sectionKeys) ? sectionKeys : null;
  const out: ReportSection[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') return null;
    const title = (entry as { title?: unknown }).title;
    const top = (entry as { top?: unknown }).top;
    if (typeof title !== 'string' || typeof top !== 'number' || !Number.isFinite(top)) {
      return null;
    }
    const cleanTitle = title.replace(/\s+/g, ' ').trim().slice(0, MAX_SECTION_TITLE_CHARS);
    if (!cleanTitle) continue;
    const fields = parseSectionFieldCount((entry as { fields?: unknown }).fields);
    const rawKey = keyList && typeof keyList[i] === 'string' && keyList[i] ? (keyList[i] as string) : undefined;
    out.push({
      title: cleanTitle,
      top,
      ...(rawKey ? { titleKey: rawKey } : {}),
      ...(fields ? { fields } : {}),
    });
    if (out.length >= MAX_REPORT_SECTIONS) break;
  }
  return out;
}

/**
 * Picks the section whose start is nearest above the top of the viewport (plus `offset`).
 * Returns `-1` when `sections` is empty, or `0` when the viewport is above all sections.
 */
export function computeActiveSectionIndex(params: {
  sections: readonly ReportSection[];
  iframeTop: number;
  scrollY: number;
  offset?: number;
}): number {
  const { sections, iframeTop, scrollY, offset = TOC_HIGHLIGHT_OFFSET_PX } = params;
  if (sections.length === 0) return -1;
  const threshold = scrollY + offset;
  let activeIndex = 0;
  let bestTop = -Infinity;
  for (let i = 0; i < sections.length; i++) {
    const sectionDocTop = iframeTop + sections[i]!.top;
    if (sectionDocTop <= threshold && sectionDocTop >= bestTop) {
      bestTop = sectionDocTop;
      activeIndex = i;
    }
  }
  return activeIndex;
}

/**
 * Computes the scroll target for jumping to a section:
 * `iframeTop + sectionTop - offset`, clamped at 0.
 */
export function computeSectionScrollTarget(params: {
  iframeTop: number;
  sectionTop: number;
  offset?: number;
}): number {
  const { iframeTop, sectionTop, offset = TOC_SCROLL_OFFSET_PX } = params;
  return Math.max(0, Math.round(iframeTop + sectionTop - offset));
}
