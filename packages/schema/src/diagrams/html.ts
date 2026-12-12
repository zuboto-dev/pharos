import {
  buildCompiledFigureOpenTag,
  extractDeclarativeFigureParts,
  injectDeclarativeStyle,
  scanDeclarativeFigureBlocks,
  stripTagsPlain,
  type ExtractedFigureParts,
  type ScannedFigureBlock,
} from '../declarative-html.js';
import { PHAROS_DIAGRAM_STYLE, renderDiagramSvg } from './render.js';
import {
  DIAGRAM_LIMITS,
  DIAGRAM_TYPES,
  isDiagramType,
  parseDiagramSpec,
  type DiagramType,
  type TypedDiagramSpec,
} from './schema.js';

export type DiagramValidationResult = { ok: true; count: number } | { ok: false; errors: string[] };

const DIAGRAM_ATTR = 'data-pharos-diagram';
const DIAGRAM_COMPILED_ATTR = 'data-pharos-diagram-compiled';
const DIAGRAM_STYLE_TAG_RE = /<style\b[^>]*\bdata-pharos-diagram-style\s*=\s*["']?1["']?[^>]*>/i;

function parseBlock(
  block: ScannedFigureBlock,
  ordinal: number,
):
  | { ok: true; typed: TypedDiagramSpec; parts: ExtractedFigureParts }
  | { ok: false; errors: string[] } {
  const prefix = `Diagram #${ordinal}`;
  if (block.end === -1) {
    const label = block.rawType || 'unknown';
    return {
      ok: false,
      errors: [
        `${prefix} (${label}): Unclosed <figure ${DIAGRAM_ATTR}="${label}"> block (missing </figure>).`,
      ],
    };
  }

  const normalizedType = block.rawType.trim().toLowerCase();
  if (!isDiagramType(normalizedType)) {
    return {
      ok: false,
      errors: [
        `${prefix}: Unknown diagram type "${block.rawType}". Supported types: ${DIAGRAM_TYPES.join(', ')}.`,
      ],
    };
  }
  const type: DiagramType = normalizedType;
  const parts = extractDeclarativeFigureParts(block.innerHtml, DIAGRAM_ATTR, type);
  if (parts.error) {
    return { ok: false, errors: [`${prefix} (${type}): ${parts.error}`] };
  }

  if (!parts.rawJson) {
    return {
      ok: false,
      errors: [
        `${prefix} (${type}): Missing JSON spec inside <figure ${DIAGRAM_ATTR}="${type}">. Provide a JSON object or <script type="application/json">{...}</script>.`,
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

  const result = parseDiagramSpec(type, parsedJson);
  if (!result.ok) {
    return {
      ok: false,
      errors: result.errors.map((e) => `${prefix} (${type}): ${e}`),
    };
  }

  return { ok: true, typed: result.value, parts };
}

/** Returns true when the HTML contains at least one declarative `<figure data-pharos-diagram="...">` block. */
export function hasDeclarativeDiagrams(html: string): boolean {
  return scanDeclarativeFigureBlocks(html, DIAGRAM_ATTR, DIAGRAM_COMPILED_ATTR).length > 0;
}

const MAX_REPORT_DIAGRAM_ERRORS = 25;

/**
 * Validates every declarative `<figure data-pharos-diagram="...">` block in an HTML report.
 * Returns `{ ok: true, count }` when all blocks (or 0 blocks) are valid, or `{ ok: false, errors }`
 * with crisp, agent-actionable error messages (capped at 25 errors per report).
 */
export function validateReportDiagrams(html: string): DiagramValidationResult {
  const blocks = scanDeclarativeFigureBlocks(html, DIAGRAM_ATTR, DIAGRAM_COMPILED_ATTR);
  if (blocks.length === 0) return { ok: true, count: 0 };

  if (blocks.length > DIAGRAM_LIMITS.maxDiagramsPerReport) {
    return {
      ok: false,
      errors: [
        `Report contains ${blocks.length} declarative diagrams (maximum ${DIAGRAM_LIMITS.maxDiagramsPerReport}).`,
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
      if (errors.length < MAX_REPORT_DIAGRAM_ERRORS) {
        const room = MAX_REPORT_DIAGRAM_ERRORS - errors.length;
        errors.push(...res.errors.slice(0, room));
      }
    }
  }

  if (totalErrors === 0) return { ok: true, count: blocks.length };
  if (totalErrors > MAX_REPORT_DIAGRAM_ERRORS) {
    errors.push(
      `... and ${totalErrors - MAX_REPORT_DIAGRAM_ERRORS} more diagram validation issues across this report.`,
    );
  }
  return { ok: false, errors };
}

/**
 * Deterministically compiles every valid declarative `<figure data-pharos-diagram="...">`
 * block in an HTML report into responsive, dark-mode-aware, click-to-focus inline `<svg>`
 * while preserving `<figcaption>` elements and injecting the zero-specificity Swiss diagram
 * stylesheet once. Strictly idempotent.
 */
export function compileReportDiagrams(html: string): string {
  const blocks = scanDeclarativeFigureBlocks(html, DIAGRAM_ATTR, DIAGRAM_COMPILED_ATTR);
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
    const svgWrap = renderDiagramSvg(parsed.typed, {
      diagramIndex: ordinal - 1,
      ...(captionText && !parsed.typed.spec.title ? { ariaLabel: captionText } : {}),
    });

    const openTag = buildCompiledFigureOpenTag(block.openTag, 'pharos-dg', DIAGRAM_COMPILED_ATTR);
    const caption = parsed.parts.figcaptionHtml ?? '';
    const inner =
      caption && parsed.parts.captionPosition === 'before'
        ? `${caption}\n${svgWrap}`
        : caption
          ? `${svgWrap}\n${caption}`
          : svgWrap;

    out += html.slice(cursor, block.start);
    out += `${openTag}\n${inner}\n</figure>`;
    cursor = block.end;
    compiledAny = true;
  }

  if (!compiledAny) return html;
  out += html.slice(cursor);
  return injectDeclarativeStyle(out, DIAGRAM_STYLE_TAG_RE, PHAROS_DIAGRAM_STYLE);
}

/**
 * Strips raw JSON payloads inside uncompiled `<figure data-pharos-diagram="...">` blocks while
 * retaining the `<figure data-pharos-diagram="...">` element and any `<figcaption>`, so report
 * quality linting counts declarative diagrams as visuals without inspecting raw JSON strings.
 */
export function stripDeclarativeDiagramPayloads(html: string): string {
  const blocks = scanDeclarativeFigureBlocks(html, DIAGRAM_ATTR, DIAGRAM_COMPILED_ATTR);
  if (blocks.length === 0) return html;

  let out = '';
  let cursor = 0;
  let changed = false;

  for (const block of blocks) {
    if (block.compiled || block.end === -1) continue;
    const parts = extractDeclarativeFigureParts(block.innerHtml, DIAGRAM_ATTR, block.rawType);
    out += html.slice(cursor, block.start);
    out += `${block.openTag}${parts.figcaptionHtml ?? ''}</figure>`;
    cursor = block.end;
    changed = true;
  }

  if (!changed) return html;
  out += html.slice(cursor);
  return out;
}
