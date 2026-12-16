import { validateReportCharts } from '../charts/html.js';
import { extractReportReferences, type ExtractedReportReferences } from '../connections.js';
import { validateReportDiagrams } from '../diagrams/html.js';
import { validateReportMotions } from '../motion/html.js';
import { validateVisualReportHtml } from './csp.js';
import { withPharosFrameStyle } from './editorial-css.js';
import {
  buildReportLintHints,
  evaluateReportVideoSuggestion,
  lintVisualReportHtml,
  type ReportVideoSuggestion,
  type VisualReportLintResult,
} from './lint.js';
import {
  normalizeVisualReportHtml,
  type NormalizeVisualReportOptions,
} from './runtime-bridge.js';

export interface ValidateAndLintReportOptions {
  takeaway?: string;
  sourceFileIds?: readonly string[];
  kind?: string;
  stagedHtmlUploadSupported?: boolean;
}

export type ValidateAndLintReportResult =
  | {
      ok: true;
      diagramCount: number;
      chartCount: number;
      references: ExtractedReportReferences;
      lint: VisualReportLintResult;
      lintHints: string[];
      videoSuggestion: ReportVideoSuggestion | null;
    }
  | {
      ok: false;
      stage: 'html' | 'diagram' | 'chart' | 'motion';
      errors: string[];
    };

/**
 * Unified report validation + quality lint pipeline shared across MCP publish, SQLite storage,
 * Impulse bundling, and the CLI visual gate (`pharos check`).
 */
export function validateAndLintReport(
  html: string,
  opts?: ValidateAndLintReportOptions,
): ValidateAndLintReportResult {
  const htmlRes = validateVisualReportHtml(html);
  if (!htmlRes.ok) {
    return { ok: false, stage: 'html', errors: htmlRes.errors };
  }

  const diagramRes = validateReportDiagrams(html);
  if (!diagramRes.ok) {
    return { ok: false, stage: 'diagram', errors: diagramRes.errors };
  }

  const chartRes = validateReportCharts(html);
  if (!chartRes.ok) {
    return { ok: false, stage: 'chart', errors: chartRes.errors };
  }

  const motionRes = validateReportMotions(html);
  if (!motionRes.ok) {
    return { ok: false, stage: 'motion', errors: motionRes.errors };
  }

  const references = extractReportReferences(html);
  const effectiveSourceIds =
    opts?.sourceFileIds !== undefined ? opts.sourceFileIds : references.fileIds;
  const lint = lintVisualReportHtml(html, {
    ...(opts?.takeaway !== undefined ? { takeaway: opts.takeaway } : {}),
    sourceFileIds: effectiveSourceIds,
  });
  const lintHints = buildReportLintHints(lint.warnings);
  const videoSuggestion = evaluateReportVideoSuggestion(html, {
    ...(opts?.kind !== undefined ? { kind: opts.kind } : {}),
    ...(opts?.stagedHtmlUploadSupported !== undefined
      ? { stagedHtmlUploadSupported: opts.stagedHtmlUploadSupported }
      : {}),
  });

  return {
    ok: true,
    diagramCount: diagramRes.count,
    chartCount: chartRes.count,
    references,
    lint,
    lintHints,
    videoSuggestion,
  };
}

/**
 * Formats a concise human-readable error message matching Pharos's publish validation contract.
 */
export function formatReportValidationError(
  res: Extract<ValidateAndLintReportResult, { ok: false }>,
): string {
  switch (res.stage) {
    case 'html':
      return `Invalid HTML visual report: ${res.errors.join(' ')}`;
    case 'diagram':
      return `Invalid declarative diagram in visual report: ${res.errors.join(' ')}`;
    case 'chart':
      return `Invalid declarative chart in visual report: ${res.errors.join(' ')}`;
    case 'motion':
      return `Invalid declarative motion brief in visual report: ${res.errors.join(' ')}`;
  }
}

/**
 * Unified read-time report framing helper: injects CSP + bridge/media runtime and applies
 * Swiss Base Kit, declarative diagram/chart compilation, and frame styling in one step.
 */
export function prepareReportForDisplay(
  html: string,
  title: string,
  options?: NormalizeVisualReportOptions,
): string {
  return withPharosFrameStyle(normalizeVisualReportHtml(html, title, options));
}
