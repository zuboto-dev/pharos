/**
 * Report safety, CSP, linting, bridge runtime, and framing facade.
 *
 * Implementation lives in focused modules under `./report/*`; this file preserves
 * 100% backward-compatible imports across `@pharos/schema`.
 */
export {
  MAX_REPORT_HTML_BYTES,
  REPORT_CSP_META,
  REPORT_CSP_HEADER,
  buildReportCspMeta,
  buildReportCspHeader,
  validateVisualReportHtml,
  type HtmlValidationResult,
} from './report/csp.js';

export {
  lintVisualReportHtml,
  buildReportLintHints,
  LONG_REPORT_VIDEO_WORD_THRESHOLD,
  LONG_REPORT_VIDEO_SECTION_THRESHOLD,
  LONG_REPORT_VIDEO_MIN_WORDS_WITH_SECTIONS,
  evaluateReportVideoSuggestion,
  type VisualReportLintResult,
  type ReportVideoSuggestion,
} from './report/lint.js';

export {
  stripAuthorCspMetaTags,
} from './report/html-scan.js';

export {
  PHAROS_BRIDGE_MARKER,
  canonicalizeReportHtmlForCompare,
  stripPharosInjectedRuntime,
  prepareStoredReportHtml,
  normalizeVisualReportHtml,
  type NormalizeVisualReportOptions,
} from './report/runtime-bridge.js';

export {
  PHAROS_EDITORIAL_BASE,
  PHAROS_FRAME_STYLE,
  PHAROS_FRAME_STYLE_LIGHT_ONLY,
  reportStylesDarkMode,
  withPharosFrameStyle,
} from './report/editorial-css.js';

export {
  validateAndLintReport,
  formatReportValidationError,
  prepareReportForDisplay,
  type ValidateAndLintReportOptions,
  type ValidateAndLintReportResult,
} from './report/prepare.js';
