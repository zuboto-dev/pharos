import {
  buildCompiledFigureOpenTag,
  escapeXml,
  extractDeclarativeFigureParts,
  injectDeclarativeStyle,
  scanDeclarativeFigureBlocks,
  stripTagsPlain,
  type ExtractedFigureParts,
  type ScannedFigureBlock,
} from '../declarative-html.js';
import {
  PHAROS_CHART_STYLE,
  renderChartDataTable,
  renderChartSourcesList,
  renderChartSvg,
} from './render.js';
import {
  CHART_LIMITS,
  CHART_TYPES,
  isChartType,
  parseChartSpec,
  type ChartType,
  type TypedChartSpec,
} from './schema.js';
import { extractChartTableData } from './table.js';

export type ChartValidationResult = { ok: true; count: number } | { ok: false; errors: string[] };

const CHART_ATTR = 'data-pharos-chart';
const CHART_COMPILED_ATTR = 'data-pharos-chart-compiled';
const CHART_STYLE_TAG_RE = /<style\b[^>]*\bdata-pharos-chart-style\s*=\s*["']?1["']?[^>]*>/i;

function parseBlock(
  block: ScannedFigureBlock,
  ordinal: number,
):
  | { ok: true; typed: TypedChartSpec; parts: ExtractedFigureParts }
  | { ok: false; errors: string[] } {
  const prefix = `Chart #${ordinal}`;
  if (block.end === -1) {
    const label = block.rawType || 'unknown';
    return {
      ok: false,
      errors: [
        `${prefix} (${label}): Unclosed <figure ${CHART_ATTR}="${label}"> block (missing </figure>).`,
      ],
    };
  }

  const normalizedType = block.rawType.trim().toLowerCase();
  if (!isChartType(normalizedType)) {
    return {
      ok: false,
      errors: [
        `${prefix}: Unknown chart type "${block.rawType}". Supported types: ${CHART_TYPES.join(', ')}.`,
      ],
    };
  }
  const type: ChartType = normalizedType;
  const parts = extractDeclarativeFigureParts(block.innerHtml, CHART_ATTR, type);
  if (parts.error) {
    return { ok: false, errors: [`${prefix} (${type}): ${parts.error}`] };
  }

  if (!parts.rawJson) {
    return {
      ok: false,
      errors: [
        `${prefix} (${type}): Missing JSON spec inside <figure ${CHART_ATTR}="${type}">. Provide a JSON object or <script type="application/json">{...}</script>.`,
      ],
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(parts.rawJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'syntax error';
    return {
      ok: false,
      errors: [`${prefix} (${type}): Invalid JSON — ${msg}.`],
    };
  }

  const result = parseChartSpec(type, parsedJson);
  if (!result.ok) {
    return {
      ok: false,
      errors: result.errors.map((e) => `${prefix} (${type}): ${e}`),
    };
  }

  return { ok: true, typed: result.value, parts };
}

/** Returns true when the HTML contains at least one declarative `<figure data-pharos-chart="...">` block. */
export function hasDeclarativeCharts(html: string): boolean {
  return scanDeclarativeFigureBlocks(html, CHART_ATTR, CHART_COMPILED_ATTR).length > 0;
}

/**
 * Strips inert `<pre>`, `<code>`, `<textarea>`, and HTML comments before scanning chart blocks
 * directly so standalone callers of `extractDeclarativeChartFileIds` match `extractReportReferences`.
 */
function stripInertChartContainers(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(pre|code|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

/**
 * Extracts deduplicated Pharos `fileId` references declared in `sources` across all valid
 * `<figure data-pharos-chart="...">` blocks so chart evidence auto-links into `sourceFileIds`.
 */
export function extractDeclarativeChartFileIds(html: string): string[] {
  const blocks = scanDeclarativeFigureBlocks(
    stripInertChartContainers(html),
    CHART_ATTR,
    CHART_COMPILED_ATTR,
  );
  if (blocks.length === 0) return [];
  const fileIds: string[] = [];
  const seen = new Set<string>();
  let ordinal = 0;
  for (const block of blocks) {
    ordinal += 1;
    if (block.compiled || block.end === -1) continue;
    const parsed = parseBlock(block, ordinal);
    if (!parsed.ok) continue;
    for (const src of parsed.typed.spec.sources ?? []) {
      const fid = src.fileId?.trim();
      if (!fid || seen.has(fid)) continue;
      seen.add(fid);
      fileIds.push(fid);
    }
  }
  return fileIds;
}

const MAX_REPORT_CHART_ERRORS = 25;

/**
 * Validates every declarative `<figure data-pharos-chart="...">` block in an HTML report.
 * Returns `{ ok: true, count }` when all blocks (or 0 blocks) are valid, or `{ ok: false, errors }`
 * with crisp, agent-actionable error messages (capped at 25 errors per report).
 */
export function validateReportCharts(html: string): ChartValidationResult {
  const blocks = scanDeclarativeFigureBlocks(html, CHART_ATTR, CHART_COMPILED_ATTR);
  if (blocks.length === 0) return { ok: true, count: 0 };

  if (blocks.length > CHART_LIMITS.maxChartsPerReport) {
    return {
      ok: false,
      errors: [
        `Report contains ${blocks.length} declarative charts (maximum ${CHART_LIMITS.maxChartsPerReport}).`,
      ],
    };
  }

  const errors: string[] = [];
  let totalErrors = 0;
  let ordinal = 0;
  for (const block of blocks) {
    ordinal += 1;
    if (block.compiled) continue;
    const res = parseBlock(block, ordinal);
    if (!res.ok) {
      totalErrors += res.errors.length;
      if (errors.length < MAX_REPORT_CHART_ERRORS) {
        const room = MAX_REPORT_CHART_ERRORS - errors.length;
        errors.push(...res.errors.slice(0, room));
      }
    }
  }

  if (totalErrors === 0) return { ok: true, count: blocks.length };
  if (totalErrors > MAX_REPORT_CHART_ERRORS) {
    errors.push(
      `... and ${totalErrors - MAX_REPORT_CHART_ERRORS} more chart validation issues across this report.`,
    );
  }
  return { ok: false, errors };
}

/**
 * Deterministically compiles every valid declarative `<figure data-pharos-chart="...">`
 * block in an HTML report into responsive, dark-mode-aware, click-to-focus inline `<svg>`
 * while preserving `<figcaption>` elements and injecting the zero-specificity Swiss chart
 * stylesheet once. Strictly idempotent.
 */
export function compileReportCharts(html: string): string {
  const blocks = scanDeclarativeFigureBlocks(html, CHART_ATTR, CHART_COMPILED_ATTR);
  if (blocks.length === 0) return html;

  let out = '';
  let cursor = 0;
  let compiledAny = false;
  let ordinal = 0;

  for (const block of blocks) {
    ordinal += 1;
    if (block.compiled || block.end === -1) continue;

    const parsed = parseBlock(block, ordinal);
    if (!parsed.ok) continue;

    const captionText = parsed.parts.figcaptionHtml
      ? stripTagsPlain(parsed.parts.figcaptionHtml)
      : undefined;
    const svgWrap = renderChartSvg(parsed.typed, {
      ...(captionText && !parsed.typed.spec.title ? { ariaLabel: captionText } : {}),
    });
    const tableData = extractChartTableData(parsed.typed);
    const hasSources = tableData.sources.length > 0;
    const titleHtml = parsed.typed.spec.title
      ? `<span class="pharos-ch-title">${escapeXml(parsed.typed.spec.title)}</span>`
      : '';
    const headClass = titleHtml ? 'pharos-ch-head' : 'pharos-ch-head pharos-ch-head-only-tabs';
    const swId = `pharos-ch-${ordinal}`;
    const tabsHtml =
      `<div class="${headClass}">${titleHtml}` +
      `<div class="pharos-ch-tabs" role="tablist" aria-label="Chart view">` +
      `<button type="button" class="pharos-ch-tab" role="tab" id="${swId}-tab-chart" aria-controls="${swId}-panel-chart" aria-selected="true" tabindex="0" data-ch-tab="chart">Chart</button>` +
      `<button type="button" class="pharos-ch-tab" role="tab" id="${swId}-tab-table" aria-controls="${swId}-panel-table" aria-selected="false" tabindex="-1" data-ch-tab="table">Table</button>` +
      (hasSources
        ? `<button type="button" class="pharos-ch-tab" role="tab" id="${swId}-tab-sources" aria-controls="${swId}-panel-sources" aria-selected="false" tabindex="-1" data-ch-tab="sources">Sources (${tableData.sources.length})</button>`
        : '') +
      `</div></div>`;
    const panelsHtml =
      `${tabsHtml}\n` +
      `<div class="pharos-ch-panel" role="tabpanel" id="${swId}-panel-chart" aria-labelledby="${swId}-tab-chart" data-ch-panel="chart">${svgWrap}</div>\n` +
      `<div class="pharos-ch-panel" role="tabpanel" id="${swId}-panel-table" aria-labelledby="${swId}-tab-table" data-ch-panel="table" hidden>${renderChartDataTable(tableData, parsed.typed.spec.title ?? captionText)}</div>` +
      (hasSources
        ? `\n<div class="pharos-ch-panel" role="tabpanel" id="${swId}-panel-sources" aria-labelledby="${swId}-tab-sources" data-ch-panel="sources" hidden>${renderChartSourcesList(tableData.sources)}</div>`
        : '');

    const openTag = buildCompiledFigureOpenTag(block.openTag, 'pharos-ch', CHART_COMPILED_ATTR);
    const caption = parsed.parts.figcaptionHtml ?? '';
    const inner =
      caption && parsed.parts.captionPosition === 'before'
        ? `${caption}\n${panelsHtml}`
        : caption
          ? `${panelsHtml}\n${caption}`
          : panelsHtml;

    out += html.slice(cursor, block.start);
    out += `${openTag}\n${inner}\n</figure>`;
    cursor = block.end;
    compiledAny = true;
  }

  if (!compiledAny) return html;
  out += html.slice(cursor);
  return injectDeclarativeStyle(out, CHART_STYLE_TAG_RE, PHAROS_CHART_STYLE);
}

/**
 * Strips raw JSON payloads inside uncompiled `<figure data-pharos-chart="...">` blocks while
 * retaining the `<figure data-pharos-chart="...">` element and any `<figcaption>`, so report
 * quality linting counts declarative charts as visuals without inspecting raw JSON strings.
 */
export function stripDeclarativeChartPayloads(html: string): string {
  const blocks = scanDeclarativeFigureBlocks(html, CHART_ATTR, CHART_COMPILED_ATTR);
  if (blocks.length === 0) return html;

  let out = '';
  let cursor = 0;
  let changed = false;

  for (const block of blocks) {
    if (block.compiled || block.end === -1) continue;
    const parts = extractDeclarativeFigureParts(block.innerHtml, CHART_ATTR, block.rawType);
    out += html.slice(cursor, block.start);
    out += `${block.openTag}${parts.figcaptionHtml ?? ''}</figure>`;
    cursor = block.end;
    changed = true;
  }

  if (!changed) return html;
  out += html.slice(cursor);
  return out;
}
