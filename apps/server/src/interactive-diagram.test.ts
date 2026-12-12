import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MAX_REPORT_HTML_BYTES,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  validateVisualReportHtml,
} from '@pharos/schema';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXAMPLE_PATH = resolve(
  HERE,
  '../../../skills/pharos-reporter/examples/06-interactive-diagram.html',
);

describe('Interactive diagram report example', () => {
  const html = readFileSync(EXAMPLE_PATH, 'utf8');

  it('passes validateVisualReportHtml and lintVisualReportHtml with no warnings', () => {
    expect(validateVisualReportHtml(html)).toEqual({ ok: true });
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(MAX_REPORT_HTML_BYTES);

    const lint = lintVisualReportHtml(html, {
      takeaway:
        'Morning bakery orders move from intake to doorstep in 14 hours; the deck oven is the single bottleneck.',
    });
    expect(lint.warnings).toEqual([]);
    expect(lint.metrics.hasSvg).toBe(true);
    expect(lint.metrics.hasKpi).toBe(true);
    expect(lint.metrics.wordsBeforeVisual).toBeLessThanOrEqual(90);

    const normalized = normalizeVisualReportHtml(html, 'Bakery Order-to-Delivery');
    expect(normalized).toContain('pharos:theme');
    expect(normalized).toContain('pharos:sections');
  });

  it('contains data-section sections, interactive SVG diagram controls, light/dark variables, and no outside URLs', () => {
    // At least two data-section sections for Pharos table of contents
    const sections = html.match(/data-section="[^"]+"/g) ?? [];
    expect(sections.length).toBeGreaterThanOrEqual(2);

    // Zero outside URLs (no http://, https://, or protocol-relative // loads)
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/(?:src|href)\s*=\s*["']\s*\/\//i);
    expect(html).not.toMatch(/@import\b/i);

    // Light and dark theme CSS hooks matching Pharos bridge
    expect(html).toContain(':root');
    expect(html).toContain('html.dark');

    // Interactive diagram structure: 6-8 boxes, arrows, filter chips, side detail card, zoom/pan controls
    const boxes = html.match(/class="node(?:\s[^"]*)?"/g) ?? [];
    expect(boxes.length).toBeGreaterThanOrEqual(6);
    expect(boxes.length).toBeLessThanOrEqual(8);
    expect(html).toContain('class="edge');
    expect(html).toContain('data-filter=');
    expect(html).toContain('id="detail-card"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("ev.key === '+'");
  });
});
