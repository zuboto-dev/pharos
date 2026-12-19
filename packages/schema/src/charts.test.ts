import { describe, expect, it } from 'vitest';
import {
  CHART_TYPES,
  MAX_CHART_NUMBER,
  PHAROS_CHART_STYLE,
  PHAROS_CHART_STYLE_MARKER,
  compileReportCharts,
  extractChartTableData,
  extractReportReferences,
  isValidIsoDate,
  layoutChart,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  parseChartSpec,
  renderChartSvg,
  validateReportCharts,
  validateReportDiagrams,
  validateVisualReportHtml,
  withPharosFrameStyle,
  type BoundingBox,
  type ChartType,
  type TypedChartSpec,
} from './index.js';

function assertBoxesValid(
  boxes: readonly BoundingBox[],
  width: number,
  height: number,
  label: string,
  checkOverlaps: boolean,
): void {
  for (const b of boxes) {
    expect(Number.isFinite(b.x) && Number.isFinite(b.y), `${label}: non-finite pos on ${b.id}`).toBe(
      true,
    );
    expect(Number.isFinite(b.w) && Number.isFinite(b.h), `${label}: non-finite size on ${b.id}`).toBe(
      true,
    );
    expect(b.x, `${label}: ${b.id} x < 0`).toBeGreaterThanOrEqual(-1);
    expect(b.y, `${label}: ${b.id} y < 0`).toBeGreaterThanOrEqual(-1);
    expect(b.x + b.w, `${label}: ${b.id} right > ${width}`).toBeLessThanOrEqual(width + 2);
    expect(b.y + b.h, `${label}: ${b.id} bottom > ${height}`).toBeLessThanOrEqual(height + 2);
  }
  if (!checkOverlaps) return;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const ox = a.x < b.x + b.w && a.x + a.w > b.x;
      const oy = a.y < b.y + b.h && a.y + a.h > b.y;
      expect(ox && oy, `${label}: "${a.id}" and "${b.id}" overlapped`).toBe(false);
    }
  }
}

const VALID_CHART_SPECS: Record<ChartType, Record<string, unknown>> = {
  waterfall: {
    title: 'Quarterly ARR bridge',
    unit: '$',
    start: { label: 'Q1 Base', value: 1200 },
    steps: [
      { label: 'New seats', value: 340, note: '14 new teams' },
      { label: 'Expansion', value: 125 },
      { label: 'Gross ARR', kind: 'subtotal' },
      { label: 'Contraction', value: -85 },
      { label: 'Churn', value: -160 },
    ],
    totalLabel: 'Q2 Ending',
  },
  sankey: {
    title: 'Engineering hours by track and outcome',
    unit: 'h',
    columns: ['Track', 'Review', 'Outcome'],
    nodes: [
      { key: 'core', label: 'Core Engine' },
      { key: 'docs', label: 'Docs & Guides' },
      { key: 'auto', label: 'Auto Checks' },
      { key: 'peer', label: 'Peer Review' },
      { key: 'shipped', label: 'Shipped', tone: 'accent' },
      { key: 'rework', label: 'Rework', tone: 'warn' },
    ],
    flows: [
      { from: 'core', to: 'auto', value: 42 },
      { from: 'core', to: 'peer', value: 28 },
      { from: 'docs', to: 'auto', value: 18 },
      { from: 'docs', to: 'peer', value: 12 },
      { from: 'auto', to: 'shipped', value: 52 },
      { from: 'auto', to: 'rework', value: 8 },
      { from: 'peer', to: 'shipped', value: 31 },
      { from: 'peer', to: 'rework', value: 9 },
    ],
  },
  quadrant: {
    title: 'Release candidate priority matrix',
    xAxis: { label: 'Implementation effort', low: 'Small', high: 'Large' },
    yAxis: { label: 'Owner impact', low: 'Low', high: 'High' },
    quadrants: {
      topLeft: 'Do first',
      topRight: 'Plan carefully',
      bottomLeft: 'Fill in',
      bottomRight: 'Defer',
    },
    highlight: 'Do first',
    items: [
      { key: 'charts', label: 'Chart Kit', x: 24, y: 86, emphasis: true, note: 'Phase B deliverable' },
      { key: 'cache', label: 'Query cache', x: 32, y: 72 },
      { key: 'sync', label: 'Multi-node sync', x: 82, y: 80 },
      { key: 'icons', label: 'Icon polish', x: 18, y: 28 },
      { key: 'rewrite', label: 'Storage rewrite', x: 88, y: 18, tone: 'warn' },
    ],
  },
  swimlane: {
    title: 'Change review handoff timeline',
    lanes: [
      { key: 'agent', label: 'Agent' },
      { key: 'peer', label: 'Peer Reviewer' },
      { key: 'owner', label: 'Owner' },
    ],
    steps: [
      { key: 'build', lane: 'agent', label: 'Build & test', status: 'done' },
      { key: 'audit', lane: 'peer', label: 'CLI peer review', status: 'done', wait: '12 min' },
      { key: 'fix', lane: 'agent', label: 'Apply fixes', status: 'done' },
      { key: 'decide', lane: 'owner', label: 'Merge decision', status: 'waiting', wait: '6 h' },
      { key: 'ship', lane: 'owner', label: 'Main branch updated', kind: 'milestone', status: 'active' },
    ],
  },
  'plan-bars': {
    title: 'Report kit rollout schedule',
    lanes: ['Schema & Engine', 'Verification'],
    today: '2026-12-10',
    gates: [{ date: '2026-12-14', label: 'Release freeze' }],
    items: [
      {
        key: 'phase_a',
        label: 'Diagram Kit (Phase A)',
        lane: 'Schema & Engine',
        start: '2026-12-02',
        end: '2026-12-08',
        status: 'done',
      },
      {
        key: 'phase_b',
        label: 'Chart Kit (Phase B)',
        lane: 'Schema & Engine',
        start: '2026-12-09',
        end: '2026-12-12',
        status: 'doing',
        dependsOn: ['phase_a'],
      },
      {
        key: 'qa',
        label: 'Chrome & Peer QA',
        lane: 'Verification',
        start: '2026-12-11',
        end: '2026-12-13',
        status: 'blocked',
        dependsOn: ['phase_b'],
      },
      {
        key: 'launch',
        label: 'Merge to main',
        lane: 'Verification',
        date: '2026-12-15',
        status: 'todo',
        dependsOn: ['qa'],
      },
    ],
  },
  dumbbell: {
    title: 'Median report compile latency before vs after',
    firstLabel: 'Hand-coded',
    secondLabel: 'Compiled kit',
    better: 'down',
    unit: 'ms',
    items: [
      { label: 'Waterfall bridge', first: 142, second: 18 },
      { label: 'Sankey allocation', first: 210, second: 24 },
      { label: 'Quadrant matrix', first: 96, second: 14 },
      { label: 'Plan schedule', first: 118, second: 16 },
    ],
  },
  bar: {
    title: 'Latency by Storage Backend',
    orientation: 'horizontal',
    suffix: 'ms',
    target: { value: 120, label: 'SLA Target', tone: 'warn' },
    items: [
      { label: 'In-memory cache', value: 14, tone: 'accent', note: 'Pre-gzipped hit' },
      { label: 'SQLite WAL read', value: 48 },
      { label: 'Remote replica', value: 136, tone: 'danger' },
    ],
    sources: [
      { fileId: 'file_bench_csv', label: 'Benchmark CSV' },
      { label: 'Staging telemetry run (Dec 2026)' },
    ],
  },
  line: {
    title: 'Bundle & Storage Footprint Over Releases',
    xLabels: ['v0.1', 'v0.2', 'v0.3', 'v0.4'],
    suffix: ' KB',
    target: { value: 200, label: 'Target cap', tone: 'warn' },
    series: [
      { label: 'Stored HTML', tone: 'accent', values: [210, 198, 192, 24] },
      { label: 'Bridge payload', tone: 'neutral', values: [140, 155, 165, 165] },
    ],
    sources: [{ fileId: 'file_size_audit', label: 'Payload Size Audit' }],
  },
  'bar-table': {
    title: 'Candidate Storage Adapters Ranked by Readiness',
    labelHeading: 'Adapter',
    valueHeading: 'Score',
    extraColumns: ['Effort', 'Status'],
    sort: 'desc',
    suffix: '/100',
    max: 100,
    rows: [
      { label: 'SQLite WAL (Local)', value: 96, tone: 'accent', extra: ['Shipped', 'Live'] },
      { label: 'PostgreSQL (Cloud)', value: 78, extra: ['2 wks', 'Next'] },
      { label: 'Turso / libSQL', value: 64, tone: 'warn', extra: ['3 wks', 'Evaluated'] },
    ],
    sources: [{ fileId: 'file_adapter_matrix', label: 'Adapter Scorecard CSV' }],
  },
};

function wrapEditorialHtml(bodyInner: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Chart Kit Report</title></head>
<body>
<main class="page pharos-editorial">
<h1>Declarative charts compile with zero custom styles</h1>
<p class="lead">Every chart type compiles deterministically with dark-mode parity and click focus.</p>
<div class="kpis">
  <div class="kpi"><div class="val">6</div><div class="lab">Chart types</div></div>
  <div class="kpi accent"><div class="val">0</div><div class="lab">Lines of report CSS</div></div>
</div>
<section class="sec" data-section="Compiled visual">
<h2><span class="sec-num">1</span>Compiled visual</h2>
${bodyInner}
</section>
</main>
</body>
</html>`;
}

describe('Report Chart Kit (9 declarative chart types)', () => {
  it('validates, lays out cleanly, and deterministically compiles all 9 chart types', () => {
    expect(CHART_TYPES).toEqual([
      'waterfall',
      'sankey',
      'quadrant',
      'swimlane',
      'plan-bars',
      'dumbbell',
      'bar',
      'line',
      'bar-table',
    ]);

    for (const type of CHART_TYPES) {
      const parsed = parseChartSpec(type, VALID_CHART_SPECS[type]);
      expect(parsed.ok, `parseChartSpec(${type}) failed`).toBe(true);
      if (!parsed.ok) continue;

      const scene = layoutChart(parsed.value);
      expect(scene.width).toBeGreaterThan(0);
      expect(scene.height).toBeGreaterThan(0);
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, `${type}:items`, false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, `${type}:labels`, true);

      const svg1 = renderChartSvg(parsed.value, {}, scene);
      const svg2 = renderChartSvg(parsed.value, {}, scene);
      expect(svg1).toBe(svg2);
      expect(svg1).toContain(`data-ch-type="${type}"`);
      expect(svg1).toContain('data-pharos-ch="1"');
      expect(svg1).not.toContain('NaN');
      expect(svg1).not.toMatch(/https?:\/\//i);

      // Every <rect> in compiled SVG stays within Swiss <= 4 px corner budget
      for (const m of svg1.matchAll(/<rect\b([^>]*)>/gi)) {
        for (const r of (m[1] ?? '').matchAll(/\br[xy]\s*=\s*["']?\s*(\d*\.?\d+)/gi)) {
          expect(Number(r[1]), `${type} SVG rect corner > 4px`).toBeLessThanOrEqual(4);
        }
      }

      // Test both <script type="application/json"> and raw JSON forms
      const scriptForm = wrapEditorialHtml(
        `<figure id="ch-${type}" data-pharos-chart="${type}">
          <script type="application/json">${JSON.stringify(VALID_CHART_SPECS[type])}</script>
          <figcaption>FIG. 1 · ${type} chart</figcaption>
        </figure>`,
      );
      const rawForm = wrapEditorialHtml(
        `<figure class="wide" data-pharos-chart="${type}">
          ${JSON.stringify(VALID_CHART_SPECS[type])}
          <figcaption>FIG. 1 · ${type} chart</figcaption>
        </figure>`,
      );

      expect(validateVisualReportHtml(scriptForm)).toEqual({ ok: true });
      expect(validateVisualReportHtml(rawForm)).toEqual({ ok: true });
      expect(validateReportCharts(scriptForm)).toEqual({ ok: true, count: 1 });
      expect(validateReportCharts(rawForm)).toEqual({ ok: true, count: 1 });

      const compiledScript = compileReportCharts(scriptForm);
      const compiledRaw = compileReportCharts(rawForm);

      expect(compiledScript).toContain('data-pharos-chart-compiled="1"');
      expect(compiledScript).toContain(`id="ch-${type}"`);
      expect(compiledScript).toContain('class="pharos-ch"');
      expect(compiledScript).toContain(`<figcaption>FIG. 1 · ${type} chart</figcaption>`);
      expect(compiledScript).toContain(PHAROS_CHART_STYLE_MARKER);
      expect(compiledRaw).toContain('class="wide pharos-ch"');
      expect(compiledRaw).toContain(`data-ch-type="${type}"`);

      // Strictly idempotent
      expect(compileReportCharts(compiledScript)).toBe(compiledScript);

      // Zero linter warnings on BOTH uncompiled and compiled (withPharosFrameStyle) reports
      const uncompiledLint = lintVisualReportHtml(scriptForm, {
        takeaway: 'All six declarative chart types render cleanly with zero custom CSS.',
      });
      expect(uncompiledLint.warnings, `uncompiled ${type} warnings`).toEqual([]);
      expect(uncompiledLint.metrics.hasSvg).toBe(true);

      const framed = withPharosFrameStyle(scriptForm);
      expect(withPharosFrameStyle(framed)).toBe(framed);
      const compiledLint = lintVisualReportHtml(framed, {
        takeaway: 'All six declarative chart types render cleanly with zero custom CSS.',
      });
      expect(compiledLint.warnings, `compiled ${type} warnings`).toEqual([]);
      expect(compiledLint.metrics.hasSvg).toBe(true);
    }
  });

  it('supports friendly aliases (tint, arrows, before/after) and caption-before-JSON', () => {
    const html = wrapEditorialHtml(`
      <figure data-pharos-chart="quadrant">
        <figcaption>Top caption</figcaption>
        <script type="application/json">
          {"xAxis":{"label":"X"},"yAxis":{"label":"Y"},"quadrants":{"topLeft":"A","topRight":"B","bottomLeft":"C","bottomRight":"D"},"tint":"A","items":[{"label":"P1","x":25,"y":75}]}
        </script>
      </figure>
      <figure data-pharos-chart="swimlane">
        {"lanes":[{"key":"a","label":"Team A"}],"steps":[{"key":"s1","lane":"a","label":"One"},{"key":"s2","lane":"a","label":"Two"}],"arrows":[{"from":"s1","to":"s2","label":"5m"}]}
      </figure>
      <figure data-pharos-chart="dumbbell">
        {"beforeLabel":"Old","afterLabel":"New","items":[{"label":"Build","before":40,"after":12}]}
      </figure>
    `);
    expect(validateReportCharts(html)).toEqual({ ok: true, count: 3 });
    const compiled = compileReportCharts(html);
    const capIdx = compiled.indexOf('<figcaption>Top caption</figcaption>');
    const svgIdx = compiled.indexOf('data-ch-type="quadrant"');
    expect(capIdx).toBeGreaterThan(-1);
    expect(capIdx).toBeLessThan(svgIdx);
    expect(compiled).toContain('data-ch-type="swimlane"');
    expect(compiled).toContain('data-ch-type="dumbbell"');
    expect(compiled).toContain('Old');
    expect(compiled).toContain('New');
  });

  it('rejects malformed JSON, unknown types, broken references, bad dates, and semantic violations', () => {
    // Unknown chart type
    const badType = validateReportCharts('<figure data-pharos-chart="pie">{}</figure>');
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.errors[0]).toMatch(/Unknown chart type "pie"/);
      expect(badType.errors[0]).toMatch(/waterfall, sankey, quadrant, swimlane, plan-bars, dumbbell/);
    }

    // Invalid JSON & empty & unclosed & bad script type
    expect(validateReportCharts('<figure data-pharos-chart="waterfall">{ broken }</figure>').ok).toBe(false);
    expect(validateReportCharts('<figure data-pharos-chart="waterfall"><figcaption>X</figcaption></figure>').ok).toBe(false);
    expect(validateReportCharts('<figure data-pharos-chart="waterfall">{"steps":[]}').ok).toBe(false);
    expect(
      validateReportCharts('<figure data-pharos-chart="waterfall"><script type="text/javascript">{}</script></figure>').ok,
    ).toBe(false);

    // Waterfall: missing value on delta, mismatched subtotal
    const badWfDelta = parseChartSpec('waterfall', { steps: [{ label: 'Missing' }] });
    expect(badWfDelta.ok).toBe(false);
    if (!badWfDelta.ok) expect(badWfDelta.errors[0]).toMatch(/delta step and requires a numeric value/);

    const badWfSub = parseChartSpec('waterfall', {
      start: { label: 'Start', value: 100 },
      steps: [
        { label: 'Add', value: 50 },
        { label: 'Wrong sub', kind: 'subtotal', value: 999 },
      ],
    });
    expect(badWfSub.ok).toBe(false);
    if (!badWfSub.ok) expect(badWfSub.errors[0]).toMatch(/running sum is 150/);

    // Sankey: cycle, unknown ref, isolated node, column mismatch
    const cycleSankey = parseChartSpec('sankey', {
      nodes: [
        { key: 'a', label: 'A' },
        { key: 'b', label: 'B' },
      ],
      flows: [
        { from: 'a', to: 'b', value: 10 },
        { from: 'b', to: 'a', value: 5 },
      ],
    });
    expect(cycleSankey.ok).toBe(false);
    if (!cycleSankey.ok) expect(cycleSankey.errors.some((e) => /form a cycle/.test(e))).toBe(true);

    const badSankeyRef = parseChartSpec('sankey', {
      nodes: [
        { key: 'a', label: 'A' },
        { key: 'b', label: 'B' },
        { key: 'iso', label: 'Isolated' },
      ],
      flows: [{ from: 'a', to: 'ghost', value: 10 }],
      columns: ['One'],
    });
    expect(badSankeyRef.ok).toBe(false);
    if (!badSankeyRef.ok) {
      expect(badSankeyRef.errors.some((e) => /ghost/.test(e))).toBe(true);
      expect(badSankeyRef.errors.some((e) => /no incoming or outgoing flow/.test(e))).toBe(true);
    }

    // Quadrant: out-of-range x, invalid highlight, inverted axis
    const badQuad = parseChartSpec('quadrant', {
      xAxis: { label: 'X', min: 100, max: 10 },
      yAxis: { label: 'Y', min: 0, max: 100 },
      quadrants: { topLeft: 'TL', topRight: 'TR', bottomLeft: 'BL', bottomRight: 'BR' },
      highlight: 'Nowhere',
      items: [{ label: 'P', x: 50, y: 150 }],
    });
    expect(badQuad.ok).toBe(false);
    if (!badQuad.ok) {
      expect(badQuad.errors.some((e) => /must be greater than min/.test(e))).toBe(true);
      expect(badQuad.errors.some((e) => /highlight "Nowhere"/.test(e))).toBe(true);
      expect(badQuad.errors.some((e) => /outside yAxis range/.test(e))).toBe(true);
    }

    // Swimlane: unknown lane & self-handoff
    const badSwim = parseChartSpec('swimlane', {
      lanes: [{ key: 'eng', label: 'Eng' }],
      steps: [{ key: 's1', lane: 'ghost_lane', label: 'Step' }],
      handoffs: [{ from: 's1', to: 's1' }],
    });
    expect(badSwim.ok).toBe(false);
    if (!badSwim.ok) {
      expect(badSwim.errors.some((e) => /ghost_lane/.test(e))).toBe(true);
      expect(badSwim.errors.some((e) => /point from "s1" to itself/.test(e))).toBe(true);
    }

    // Plan-bars: impossible calendar date, reversed bar, mixed date+start, unknown dependency
    const badPlan = parseChartSpec('plan-bars', {
      today: '2026-02-30',
      items: [
        { key: 'a', label: 'Reversed', start: '2026-12-10', end: '2026-12-05' },
        { key: 'b', label: 'Mixed', start: '2026-12-01', end: '2026-12-05', date: '2026-12-03', dependsOn: ['missing'] },
      ],
    });
    expect(badPlan.ok).toBe(false);
    if (!badPlan.ok) {
      expect(badPlan.errors.some((e) => /2026-02-30/.test(e))).toBe(true);
      expect(badPlan.errors.some((e) => /before its start/.test(e))).toBe(true);
      expect(badPlan.errors.some((e) => /both date and start\/end/.test(e))).toBe(true);
      expect(badPlan.errors.some((e) => /depends on "missing"/.test(e))).toBe(true);
    }

    // Comments & scripts ignored
    const ignored = `<!doctype html><html><body>
      <!-- <figure data-pharos-chart="broken">{bad</figure> -->
      <script>var s = '<figure data-pharos-chart="broken">{bad</figure>';</script>
      <template><figure data-pharos-chart="broken">{bad</figure></template>
      <p>Clean</p>
    </body></html>`;
    expect(validateReportCharts(ignored)).toEqual({ ok: true, count: 0 });
  });

  it('escapes HTML/XML metacharacters across chart labels to prevent XSS', () => {
    const xss = `<img src=x onerror="alert('xss')"> & "q"`;
    const html = wrapEditorialHtml(`
      <figure data-pharos-chart="waterfall">
        <script type="application/json">${JSON.stringify({
          title: xss,
          start: { label: xss, value: 10 },
          steps: [{ label: `<b>delta</b>`, value: 5, note: `<script>evil()</script>` }],
        }).replaceAll('</script>', '<\\/script>')}</script>
      </figure>
    `);
    expect(validateReportCharts(html)).toEqual({ ok: true, count: 1 });
    const compiled = compileReportCharts(html);
    expect(compiled).toContain('data-pharos-chart-compiled="1"');
    expect(compiled).not.toContain('<img src=x');
    expect(compiled).not.toContain('<b>delta</b>');
    expect(compiled).not.toContain('<script>evil()');
    expect(compiled).toContain('&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;');
  });

  it('handles S1-S4 hardening: marker-in-prose, 20k DoS < 150ms, quote-aware attrs, single-pass raw entities', () => {
    // S1: prose naming data-pharos-chart-style="1" never suppresses <style data-pharos-chart-style="1">
    const docAboutKit = wrapEditorialHtml(`
      <p>Compiled charts inject data-pharos-chart-style="1" and data-pharos-chart="waterfall" markers.</p>
      <figure data-pharos-chart="waterfall">
        <script type="application/json">${JSON.stringify(VALID_CHART_SPECS.waterfall)}</script>
      </figure>
    `);
    const compiledKitDoc = compileReportCharts(docAboutKit);
    expect(compiledKitDoc).toContain('<style data-pharos-chart-style="1">');
    expect(compiledKitDoc).toContain('--ch-bg:#0a0a0a;');

    // S2: 20,000-item adversarial payloads fail in O(1) (< 150ms) with bounded errors across all 6 types
    const adversarialCases: Array<[ChartType, Record<string, unknown>, RegExp]> = [
      [
        'waterfall',
        { steps: Array.from({ length: 20_000 }, (_, i) => ({ label: `S${i}`, value: 1 })) },
        /20000 steps exceeds maximum 24/,
      ],
      [
        'sankey',
        {
          nodes: Array.from({ length: 20_000 }, (_, i) => ({ key: `n${i}`, label: `N${i}` })),
          flows: [{ from: 'n0', to: 'n1', value: 1 }],
        },
        /20000 nodes exceeds maximum 36/,
      ],
      [
        'sankey',
        {
          nodes: [
            { key: 'a', label: 'A' },
            { key: 'b', label: 'B' },
          ],
          flows: Array.from({ length: 20_000 }, () => ({ from: 'a', to: 'b', value: 1 })),
        },
        /20000 flows exceeds maximum 80/,
      ],
      [
        'quadrant',
        {
          xAxis: { label: 'X' },
          yAxis: { label: 'Y' },
          quadrants: { topLeft: 'A', topRight: 'B', bottomLeft: 'C', bottomRight: 'D' },
          items: Array.from({ length: 20_000 }, (_, i) => ({ label: `P${i}`, x: 50, y: 50 })),
        },
        /20000 items exceeds maximum 24/,
      ],
      [
        'swimlane',
        {
          lanes: [{ key: 'l', label: 'L' }],
          steps: Array.from({ length: 20_000 }, (_, i) => ({ key: `s${i}`, lane: 'l', label: `S${i}` })),
        },
        /20000 steps exceeds maximum 30/,
      ],
      [
        'plan-bars',
        {
          items: Array.from({ length: 20_000 }, (_, i) => ({
            key: `p${i}`,
            label: `P${i}`,
            date: '2026-12-10',
          })),
        },
        /20000 items exceeds maximum 40/,
      ],
      [
        'plan-bars',
        {
          items: [
            {
              key: 'p0',
              label: 'P0',
              date: '2026-12-10',
              dependsOn: Array.from({ length: 20_000 }, (_, i) => `k${i}`),
            },
          ],
        },
        /20000 dependencies exceeds maximum 40/,
      ],
      [
        'dumbbell',
        {
          items: Array.from({ length: 20_000 }, (_, i) => ({
            label: `R${i}`,
            first: 1,
            second: 2,
          })),
        },
        /20000 items exceeds maximum 30/,
      ],
    ];

    for (const [type, payload, pattern] of adversarialCases) {
      const t0 = Date.now();
      const res = parseChartSpec(type, payload);
      expect(Date.now() - t0, `adversarial ${type} exceeded 150ms`).toBeLessThan(150);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.length).toBeLessThanOrEqual(26);
        expect(res.errors[0]).toMatch(pattern);
      }
    }

    // S3: quote-aware tokenizer ignores data-pharos-chart inside title='...' and keeps data-class intact
    const attrHtml = wrapEditorialHtml(`
      <figure title='data-pharos-chart="waterfall"'><p>Not a chart</p></figure>
      <figure data-class="keep" class=bare data-pharos-chart="dumbbell">
        <script type="application/json">${JSON.stringify(VALID_CHART_SPECS.dumbbell)}</script>
      </figure>
    `);
    expect(validateReportCharts(attrHtml)).toEqual({ ok: true, count: 1 });
    const compiledAttr = compileReportCharts(attrHtml);
    expect(compiledAttr).toContain(`<figure title='data-pharos-chart="waterfall"'><p>Not a chart</p></figure>`);
    expect(compiledAttr).toContain('data-class="keep" class="bare pharos-ch"');

    // S4: single-pass raw JSON entity decode (no double-escaping)
    const rawEntityHtml = wrapEditorialHtml(`
      <figure data-pharos-chart="dumbbell">
        {"items":[{"label":"R&amp;D &lt;core&gt;","first":10,"second":25}]}
      </figure>
    `);
    expect(validateReportCharts(rawEntityHtml)).toEqual({ ok: true, count: 1 });
    const compiledEntity = compileReportCharts(rawEntityHtml);
    expect(compiledEntity).toContain('R&amp;D &lt;core&gt;');
    expect(compiledEntity).not.toContain('R&amp;amp;D');
  });

  it('enforces light/dark token parity, WCAG >= 4.5:1 contrast, Swiss CSS rules, and light-only protection', () => {
    const light = /:where\(\.pharos-ch\)\{([^}]*)\}/.exec(PHAROS_CHART_STYLE)![1]!;
    const dark = /:where\(html\.dark \.pharos-ch\)\{([^}]*)\}/.exec(PHAROS_CHART_STYLE)![1]!;

    for (const token of [
      'ch-bg',
      'ch-surface',
      'ch-subtle',
      'ch-ink',
      'ch-mute',
      'ch-faint',
      'ch-rule',
      'ch-border',
      'ch-total',
      'ch-accent',
      'ch-warn',
      'ch-danger',
      'ch-ok',
    ]) {
      expect(light).toContain(`--${token}:`);
      expect(dark).toContain(`--${token}:`);
    }

    const extractHex = (block: string, name: string) =>
      new RegExp(`--${name}:[^;]*(#[0-9a-f]{6})`).exec(block)![1]!;
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };

    for (const name of ['ch-ink', 'ch-mute', 'ch-faint', 'ch-total', 'ch-accent', 'ch-warn', 'ch-danger']) {
      expect(contrast(extractHex(light, name), '#ffffff'), `light ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(extractHex(dark, name), '#141414'), `dark ${name}`).toBeGreaterThanOrEqual(4.5);
    }

    // Swiss typography: only 400/600/700 weights, no text-transform
    const weights = new Set([...PHAROS_CHART_STYLE.matchAll(/font-weight:(\d+)/g)].map((m) => m[1]));
    for (const w of weights) expect(['400', '600', '700']).toContain(w);
    expect(PHAROS_CHART_STYLE).not.toMatch(/text-transform/);

    // Light-only report with a declarative chart keeps light-only frame protection
    const lightOnlyChart = `<!doctype html><html><head><style>body{color:#111}</style></head><body><figure data-pharos-chart="waterfall">${JSON.stringify(VALID_CHART_SPECS.waterfall)}</figure></body></html>`;
    const framedLight = withPharosFrameStyle(lightOnlyChart);
    expect(framedLight).toContain('html.dark,html.dark body{background-color:#ffffff}');
    expect(framedLight).toContain('html.dark .pharos-ch{--ch-bg:#ffffff;');
    expect(withPharosFrameStyle(framedLight)).toBe(framedLight);

    // Chart as the sole visual counts in lintVisualReportHtml without false positives from JSON text
    const chartOnly = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Build costs dropped across every workflow stage</h1>
      <figure data-pharos-chart="dumbbell">
        ${JSON.stringify({
          items: [
            { label: 'Avoid class="card" traps', first: 100, second: 40 },
            { label: 'No border-radius: 16px', first: 80, second: 20 },
          ],
        })}
        <figcaption>FIG. 1 · Build cost drop</figcaption>
      </figure>
    </main></body></html>`;
    const lint = lintVisualReportHtml(chartOnly, {
      takeaway: 'Build costs dropped cleanly across every workflow stage.',
    });
    expect(lint.metrics.hasSvg).toBe(true);
    expect(lint.metrics.wordsBeforeVisual).toBeLessThanOrEqual(10);
    expect(lint.warnings).toEqual([]);
  });

  it('maintains zero label overlaps, in-bounds placement, and zero NaN across dense randomized stress cases', () => {
    // Deterministic LCG PRNG for reproducible dense stress verification
    let seed = 4219;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const stressCases: TypedChartSpec[] = [
      // Dense 16-step waterfall crossing zero multiple times with large numbers
      {
        type: 'waterfall',
        spec: {
          unit: '$',
          start: { label: 'Opening balance', value: 45_000 },
          steps: Array.from({ length: 14 }, (_, i) =>
            i === 6
              ? { label: 'Mid-year subtotal', kind: 'subtotal' as const }
              : {
                  label: `Line item ${i + 1} adjustment`,
                  value: Math.round((rand() - 0.55) * 42_000),
                },
          ),
          totalLabel: 'Closing balance',
        },
      },
      // 4-stage dense sankey with 16 nodes
      {
        type: 'sankey',
        spec: {
          unit: 'k',
          columns: ['Channel', 'Stage', 'Segment', 'Result'],
          nodes: [
            { key: 'c0', label: 'Organic search' },
            { key: 'c1', label: 'Partner referral' },
            { key: 'c2', label: 'Direct visits' },
            { key: 'c3', label: 'Community posts' },
            { key: 's0', label: 'Trial active' },
            { key: 's1', label: 'Guided demo' },
            { key: 's2', label: 'Self-serve docs' },
            { key: 'g0', label: 'Small team' },
            { key: 'g1', label: 'Mid-market' },
            { key: 'g2', label: 'Enterprise' },
            { key: 'r0', label: 'Converted', tone: 'accent' },
            { key: 'r1', label: 'Deferred', tone: 'warn' },
            { key: 'r2', label: 'Closed lost', tone: 'danger' },
          ],
          flows: [
            { from: 'c0', to: 's0', value: 120 },
            { from: 'c0', to: 's2', value: 45 },
            { from: 'c1', to: 's1', value: 85 },
            { from: 'c2', to: 's0', value: 60 },
            { from: 'c2', to: 's1', value: 30 },
            { from: 'c3', to: 's2', value: 55 },
            { from: 's0', to: 'g0', value: 110 },
            { from: 's0', to: 'g1', value: 70 },
            { from: 's1', to: 'g1', value: 55 },
            { from: 's1', to: 'g2', value: 60 },
            { from: 's2', to: 'g0', value: 100 },
            { from: 'g0', to: 'r0', value: 130 },
            { from: 'g0', to: 'r2', value: 80 },
            { from: 'g1', to: 'r0', value: 90 },
            { from: 'g1', to: 'r1', value: 35 },
            { from: 'g2', to: 'r0', value: 42 },
            { from: 'g2', to: 'r1', value: 18 },
          ],
        },
      },
      // Crowded 24-point quadrant clustered heavily -> triggers numbered fallback cleanly
      {
        type: 'quadrant',
        spec: {
          xAxis: { label: 'Effort', low: 'Low', high: 'High' },
          yAxis: { label: 'Impact', low: 'Low', high: 'High' },
          quadrants: {
            topLeft: 'Quick wins',
            topRight: 'Big bets',
            bottomLeft: 'Minor',
            bottomRight: 'Avoid',
          },
          highlight: 'topLeft',
          items: Array.from({ length: 24 }, (_, i) => ({
            label: `Initiative item #${i + 1}`,
            x: Math.round(15 + rand() * 30 + (i % 4) * 14),
            y: Math.round(55 + rand() * 35 - (i % 3) * 18),
            emphasis: i < 2,
          })),
        },
      },
      // 5-lane dense swimlane with milestones, parallel steps, waits, and back-edge
      {
        type: 'swimlane',
        spec: {
          lanes: [
            { key: 'l0', label: 'Intake Desk' },
            { key: 'l1', label: 'Engineering' },
            { key: 'l2', label: 'Security' },
            { key: 'l3', label: 'QA Lab' },
            { key: 'l4', label: 'Release Ops' },
          ],
          steps: [
            { key: 't0', lane: 'l0', label: 'Log request', status: 'done' },
            { key: 't1', lane: 'l1', label: 'Implement feature', status: 'done', wait: '2 h' },
            { key: 't2', lane: 'l2', label: 'Threat scan', status: 'done' },
            { key: 't3', lane: 'l3', label: 'Automated suite', status: 'active', wait: '18 min' },
            { key: 't4', lane: 'l1', label: 'Patch edge case', status: 'waiting' },
            { key: 't5', lane: 'l4', label: 'Production cut', kind: 'milestone', status: 'active', wait: '4 h' },
          ],
          handoffs: [
            { from: 't0', to: 't1' },
            { from: 't0', to: 't2', label: 'Parallel' },
            { from: 't1', to: 't3' },
            { from: 't2', to: 't3' },
            { from: 't3', to: 't4', label: 'Fix', style: 'dashed' },
            { from: 't4', to: 't3' },
            { from: 't3', to: 't5' },
          ],
        },
      },
      // 16-item multi-lane plan-bars with 3 gates, today line, dependencies, milestones
      {
        type: 'plan-bars',
        spec: {
          lanes: ['Foundation', 'Rollout', 'Sign-off'],
          today: '2026-12-18',
          gates: [
            { date: '2026-12-12', label: 'Beta' },
            { date: '2026-12-22', label: 'Freeze' },
            { date: '2026-12-29', label: 'GA' },
          ],
          items: Array.from({ length: 14 }, (_, i) => {
            const lane = ['Foundation', 'Rollout', 'Sign-off'][i % 3]!;
            const startDay = 1 + i * 2;
            const endDay = Math.min(31, startDay + 3 + (i % 4));
            const pad = (d: number) => String(d).padStart(2, '0');
            return i % 5 === 4
              ? {
                  key: `m${i}`,
                  label: `Milestone gate ${i + 1}`,
                  lane,
                  date: `2026-12-${pad(endDay)}`,
                  status: 'todo' as const,
                  dependsOn: i > 0 ? [`m${i - 1}`] : [],
                }
              : {
                  key: `m${i}`,
                  label: `Workstream deliverable ${i + 1}`,
                  lane,
                  start: `2026-12-${pad(startDay)}`,
                  end: `2026-12-${pad(endDay)}`,
                  status: (['done', 'doing', 'blocked', 'late', 'todo'] as const)[i % 5],
                  dependsOn: i > 0 ? [`m${i - 1}`] : [],
                };
          }),
        },
      },
      // 18-row dumbbell with negative & positive values
      {
        type: 'dumbbell',
        spec: {
          firstLabel: 'Baseline',
          secondLabel: 'Revised',
          better: 'up',
          unit: '%',
          items: Array.from({ length: 18 }, (_, i) => ({
            label: `Benchmark suite metric #${i + 1}`,
            first: Math.round((rand() * 80 - 10) * 10) / 10,
            second: Math.round((rand() * 95 - 5) * 10) / 10,
          })),
        },
      },
    ];

    for (const item of stressCases) {
      const scene = layoutChart(item);
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, `stress:${item.type}:items`, false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, `stress:${item.type}:labels`, true);
      if (item.type === 'quadrant' && scene.type === 'quadrant') {
        expect(scene.numberedKey.length).toBe(24);
      }
      const svg = renderChartSvg(item, {}, scene);
      expect(svg).not.toContain('NaN');
      expect(svg).not.toContain('Infinity');
    }
  });

  it('executes chart click-to-focus, toggle, Enter/Space, outside-click, Escape, and diagram cross-clearing in bridge script', () => {
    const normalized = normalizeVisualReportHtml(
      wrapEditorialHtml(
        `<figure data-pharos-chart="sankey">${JSON.stringify(VALID_CHART_SPECS.sankey)}</figure>`,
      ),
      'Chart bridge runtime check',
    );
    const scriptMatch = /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i.exec(
      normalized,
    );
    expect(scriptMatch).not.toBeNull();
    const bridgeCode = scriptMatch![1]!;

    type FakeEl = {
      tagName: string;
      attrs: Map<string, string>;
      parentElement: FakeEl | null;
      children: FakeEl[];
      style: Record<string, string>;
      classList: {
        toggle: () => void;
        add: () => void;
        remove: () => void;
        contains: () => boolean;
      };
      getAttribute: (k: string) => string | null;
      setAttribute: (k: string, v: string) => void;
      removeAttribute: (k: string) => void;
      hasAttribute: (k: string) => boolean;
      closest: (sel: string) => FakeEl | null;
      querySelectorAll: (sel: string) => FakeEl[];
      contains: (other: unknown) => boolean;
    };

    const matchesSel = (el: FakeEl, sel: string): boolean => {
      if (sel === '[data-ch-focus]') return el.hasAttribute('data-ch-focus');
      if (sel === '[data-ch-item]') return el.hasAttribute('data-ch-item');
      if (sel === '[data-ch-link]') return el.hasAttribute('data-ch-link');
      if (sel === 'svg[data-pharos-ch]') return el.tagName === 'SVG' && el.hasAttribute('data-pharos-ch');
      if (sel === 'svg[data-pharos-ch][data-ch-focus]') {
        return el.tagName === 'SVG' && el.hasAttribute('data-pharos-ch') && el.hasAttribute('data-ch-focus');
      }
      if (sel === '[data-dg-node]') return el.hasAttribute('data-dg-node');
      if (sel === '[data-dg-edge]') return el.hasAttribute('data-dg-edge');
      if (sel === '[data-dg-note-edge]') return el.hasAttribute('data-dg-note-edge');
      if (sel === 'svg[data-pharos-dg]') return el.tagName === 'SVG' && el.hasAttribute('data-pharos-dg');
      if (sel === 'svg[data-pharos-dg][data-dg-focus]') {
        return el.tagName === 'SVG' && el.hasAttribute('data-pharos-dg') && el.hasAttribute('data-dg-focus');
      }
      return false;
    };

    const mk = (tagName: string, attrs: Record<string, string> = {}, parent: FakeEl | null = null): FakeEl => {
      const el: FakeEl = {
        tagName,
        attrs: new Map(Object.entries(attrs)),
        parentElement: parent,
        children: [],
        style: {},
        classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false },
        getAttribute: (k) => el.attrs.get(k) ?? null,
        setAttribute: (k, v) => {
          el.attrs.set(k, v);
        },
        removeAttribute: (k) => {
          el.attrs.delete(k);
        },
        hasAttribute: (k) => el.attrs.has(k),
        closest: (sel) => {
          let cur: FakeEl | null = el;
          while (cur) {
            if (matchesSel(cur, sel)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        querySelectorAll: (sel) => {
          const out: FakeEl[] = [];
          const walk = (n: FakeEl) => {
            for (const c of n.children) {
              if (matchesSel(c, sel)) out.push(c);
              walk(c);
            }
          };
          walk(el);
          return out;
        },
        contains: (other) => {
          let cur = other as FakeEl | null;
          while (cur) {
            if (cur === el) return true;
            cur = cur.parentElement;
          }
          return false;
        },
      };
      if (parent) parent.children.push(el);
      return el;
    };

    const body = mk('BODY');
    const chSvg = mk('SVG', { 'data-pharos-ch': '1' }, body);
    const i0 = mk(
      'G',
      {
        'data-ch-focus': 'i-0',
        'data-ch-item': '0',
        'data-ch-reach-items': '0,1',
        'data-ch-reach-links': '0',
        'aria-pressed': 'false',
      },
      chSvg,
    );
    const i1 = mk(
      'G',
      {
        'data-ch-focus': 'i-1',
        'data-ch-item': '1',
        'data-ch-reach-items': '0,1',
        'data-ch-reach-links': '0',
        'aria-pressed': 'false',
      },
      chSvg,
    );
    const i2 = mk(
      'G',
      {
        'data-ch-focus': 'i-2',
        'data-ch-item': '2',
        'data-ch-reach-items': '2',
        'data-ch-reach-links': '',
        'aria-pressed': 'false',
      },
      chSvg,
    );
    const l0 = mk(
      'PATH',
      {
        'data-ch-focus': 'l-0',
        'data-ch-link': '0',
        'data-ch-reach-items': '0,1',
        'data-ch-reach-links': '0',
        'aria-pressed': 'false',
      },
      chSvg,
    );
    const l1 = mk('PATH', { 'data-ch-link': '1' }, chSvg);

    const dgSvg = mk('SVG', { 'data-pharos-dg': '1' }, body);
    const dn0 = mk(
      'G',
      { 'data-dg-node': '0', 'data-dg-reach-nodes': '0', 'data-dg-reach-edges': '', 'aria-pressed': 'false' },
      dgSvg,
    );
    const outside = mk('P', {}, body);

    const docListeners = new Map<string, Array<(ev: unknown) => void>>();
    const doc = {
      body,
      documentElement: mk('HTML'),
      readyState: 'loading',
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      createElement: () => mk('STYLE'),
    };
    const win = {
      parent: { postMessage: () => {} },
      addEventListener: () => {},
      document: doc,
    };

    const runBridge = new Function('window', 'document', 'setTimeout', 'clearTimeout', bridgeCode);
    runBridge(
      win,
      doc,
      () => 0,
      () => {},
    );

    const fireClick = (target: FakeEl) => {
      for (const fn of docListeners.get('click') ?? []) {
        fn({ target, isTrusted: true, defaultPrevented: false, preventDefault: () => {} });
      }
    };
    const fireKey = (key: string, target: FakeEl) => {
      let prevented = false;
      for (const fn of docListeners.get('keydown') ?? []) {
        fn({
          key,
          target,
          isTrusted: true,
          preventDefault: () => {
            prevented = true;
          },
        });
      }
      return prevented;
    };

    // 1. Click chart item 0 -> illuminates 0,1 and link 0; dims item 2 and link 1
    fireClick(i0);
    expect(chSvg.getAttribute('data-ch-focus')).toBe('i-0');
    expect(i0.getAttribute('data-ch-selected')).toBe('1');
    expect(i0.getAttribute('aria-pressed')).toBe('true');
    expect(i1.hasAttribute('data-ch-dim')).toBe(false);
    expect(i2.getAttribute('data-ch-dim')).toBe('1');
    expect(l0.getAttribute('data-ch-bright')).toBe('1');
    expect(l1.getAttribute('data-ch-dim')).toBe('1');

    // 2. Click ribbon l0 directly -> selects l0, keeps nodes 0 & 1 bright
    fireClick(l0);
    expect(chSvg.getAttribute('data-ch-focus')).toBe('l-0');
    expect(l0.getAttribute('aria-pressed')).toBe('true');
    expect(l0.getAttribute('data-ch-bright')).toBe('1');
    expect(i0.hasAttribute('data-ch-dim')).toBe(false);
    expect(i1.hasAttribute('data-ch-dim')).toBe(false);
    expect(i2.getAttribute('data-ch-dim')).toBe('1');

    // 3. Clicking a diagram clears chart focus cleanly
    fireClick(dn0);
    expect(dgSvg.getAttribute('data-dg-focus')).toBe('0');
    expect(chSvg.hasAttribute('data-ch-focus')).toBe(false);
    expect(l0.getAttribute('aria-pressed')).toBe('false');

    // 4. Enter/Space on chart item focuses and clears diagram focus; Escape resets
    expect(fireKey('Enter', i1)).toBe(true);
    expect(chSvg.getAttribute('data-ch-focus')).toBe('i-1');
    expect(dgSvg.hasAttribute('data-dg-focus')).toBe(false);
    fireKey('Escape', i1);
    expect(chSvg.hasAttribute('data-ch-focus')).toBe(false);

    // 5. Space focuses item 2; outside click clears
    expect(fireKey(' ', i2)).toBe(true);
    expect(chSvg.getAttribute('data-ch-focus')).toBe('i-2');
    expect(i0.getAttribute('data-ch-dim')).toBe('1');
    fireClick(outside);
    expect(chSvg.hasAttribute('data-ch-focus')).toBe(false);
    expect(i0.hasAttribute('data-ch-dim')).toBe(false);
  });

  it('hardens against extreme numbers (1e308), unclosed <figcaption>/<script> ReDoS, report-wide error floods, plan-bars cycles, years 0001-0099, and conflicting sankey columns', () => {
    // 1. Extreme numbers (1e308, -1e308, 1e-320) rejected before layout; max-boundary (±1e15) renders zero NaN/Infinity
    expect(
      parseChartSpec('sankey', {
        nodes: [
          { key: 'a', label: 'A' },
          { key: 'b', label: 'B' },
          { key: 'c', label: 'C' },
        ],
        flows: [
          { from: 'a', to: 'c', value: 1e308 },
          { from: 'b', to: 'c', value: 1e308 },
        ],
      }).ok,
    ).toBe(false);
    expect(
      parseChartSpec('sankey', {
        nodes: [
          { key: 'a', label: 'A' },
          { key: 'b', label: 'B' },
        ],
        flows: [{ from: 'a', to: 'b', value: 1e-320 }],
      }).ok,
    ).toBe(false);
    expect(
      parseChartSpec('waterfall', {
        start: { label: 'Start', value: 1e308 },
        steps: [{ label: 'Overflow', value: 1e308 }],
      }).ok,
    ).toBe(false);
    expect(
      parseChartSpec('dumbbell', {
        items: [{ label: 'Span', first: -1e308, second: 1e308 }],
      }).ok,
    ).toBe(false);
    expect(
      parseChartSpec('quadrant', {
        xAxis: { label: 'X', min: -1e308, max: 1e308 },
        yAxis: { label: 'Y', min: 0, max: 100 },
        quadrants: { topLeft: 'TL', topRight: 'TR', bottomLeft: 'BL', bottomRight: 'BR' },
        items: [{ label: 'P', x: 0, y: 50 }],
      }).ok,
    ).toBe(false);

    // Boundary values (±MAX_CHART_NUMBER = ±1e15) compile cleanly with 0 NaN / 0 Infinity
    const maxBoundarySpecs: TypedChartSpec[] = [
      {
        type: 'sankey',
        spec: {
          nodes: [
            { key: 'a', label: 'A' },
            { key: 'b', label: 'B' },
            { key: 'c', label: 'C' },
          ],
          flows: [
            { from: 'a', to: 'c', value: MAX_CHART_NUMBER },
            { from: 'b', to: 'c', value: MAX_CHART_NUMBER },
          ],
        },
      },
      {
        type: 'waterfall',
        spec: {
          start: { label: 'Start', value: MAX_CHART_NUMBER },
          steps: [{ label: 'Plus', value: MAX_CHART_NUMBER }],
        },
      },
      {
        type: 'dumbbell',
        spec: {
          items: [{ label: 'Max span', first: -MAX_CHART_NUMBER, second: MAX_CHART_NUMBER }],
        },
      },
      {
        type: 'quadrant',
        spec: {
          xAxis: { label: 'X', min: -MAX_CHART_NUMBER, max: MAX_CHART_NUMBER },
          yAxis: { label: 'Y', min: -MAX_CHART_NUMBER, max: MAX_CHART_NUMBER },
          quadrants: { topLeft: 'TL', topRight: 'TR', bottomLeft: 'BL', bottomRight: 'BR' },
          items: [{ label: 'P', x: MAX_CHART_NUMBER, y: -MAX_CHART_NUMBER }],
        },
      },
    ];
    for (const s of maxBoundarySpecs) {
      const svg = renderChartSvg(s);
      expect(svg).not.toContain('NaN');
      expect(svg).not.toContain('Infinity');
    }

    // 2. Linear-time O(n) safety on 480 KB of unclosed <figcaption>, <script>, and <!-- tags (< 150ms!)
    const unclosedCaptions = '<figcaption>'.repeat(40_000); // ~480 KB
    const redosChartHtml = `<!doctype html><html><body><figure data-pharos-chart="waterfall">${unclosedCaptions}<script type="application/json">${JSON.stringify(VALID_CHART_SPECS.waterfall)}</script></figure></body></html>`;
    const redosDiagramHtml = `<!doctype html><html><body><figure data-pharos-diagram="flow">${unclosedCaptions}<script type="application/json">{"nodes":[{"key":"a","label":"A"}],"edges":[]}</script></figure></body></html>`;
    const unclosedScriptsHtml = `<!doctype html><html><body><figure data-pharos-chart="waterfall">${'<script>'.repeat(40_000)}${'<!--'.repeat(20_000)}</figure></body></html>`;

    const t0 = Date.now();
    expect(validateReportCharts(redosChartHtml)).toEqual({ ok: true, count: 1 });
    expect(compileReportCharts(redosChartHtml)).toContain('data-pharos-chart-compiled="1"');
    expect(validateReportDiagrams(redosDiagramHtml)).toEqual({ ok: true, count: 1 });
    expect(validateReportCharts(unclosedScriptsHtml).ok).toBe(false);
    expect(Date.now() - t0, 'unclosed tag scan regressed to superlinear time').toBeLessThan(200);

    // Also verify <figcaption> inside JSON string inside <script> never hides the real <figcaption>
    const captionInJson = wrapEditorialHtml(`
      <figure data-pharos-chart="dumbbell">
        <script type="application/json">{"items":[{"label":"Has <figcaption> tag","first":1,"second":2}]}</script>
        <figcaption>Real caption preserved</figcaption>
      </figure>
    `);
    const compiledCap = compileReportCharts(captionInJson);
    expect(compiledCap).toContain('<figcaption>Real caption preserved</figcaption>');

    // Unicode case-expansion safety: Turkish dotted capital İ (U+0130, whose .toLowerCase() has length 2)
    // before <figure>, inside <figcaption>, and inside JSON data must never shift tag offsets!
    const istanbulHtml = wrapEditorialHtml(`
      <p>İstanbul headquarters review — İzmir &amp; İstanbul corridors</p>
      <figure data-pharos-chart="waterfall">
        <figcaption>FIG. 1 · İstanbul quarterly bridge</figcaption>
        <script type="application/json">${JSON.stringify({
          title: 'İstanbul ARR bridge',
          unit: '$',
          start: { label: 'İstanbul Base', value: 100 },
          steps: [{ label: 'İzmir Growth', value: 40 }],
          totalLabel: 'İstanbul Total',
        })}</script>
      </figure>
      <figure data-pharos-diagram="flow">
        <figcaption>FIG. 2 · İstanbul workflow</figcaption>
        <script type="application/json">{"nodes":[{"key":"a","label":"İstanbul Intake"},{"key":"b","label":"İzmir Ship"}],"edges":[{"from":"a","to":"b"}]}</script>
      </figure>
    `);
    expect(validateReportCharts(istanbulHtml)).toEqual({ ok: true, count: 1 });
    expect(validateReportDiagrams(istanbulHtml)).toEqual({ ok: true, count: 1 });
    const compiledIstanbul = withPharosFrameStyle(istanbulHtml);
    expect(compiledIstanbul).toContain('data-pharos-chart-compiled="1"');
    expect(compiledIstanbul).toContain('data-pharos-diagram-compiled="1"');
    expect(compiledIstanbul).toContain('İstanbul Base');
    expect(compiledIstanbul).toContain('İzmir Growth');
    expect(compiledIstanbul).toContain('<figcaption>FIG. 1 · İstanbul quarterly bridge</figcaption>');

    // Linear two-pointer skipRanges: 12,000 <script> + 12,000 <figcaption> (both closed & unclosed) stays strictly linear
    const manyScriptsAndCaptions = `<!doctype html><html><body><figure data-pharos-chart="waterfall">${'<script type="application/json">{}</script>'.repeat(12_000)}${'<figcaption>'.repeat(12_000)}</figure></body></html>`;
    const interleavedScriptsCaptions = `<!doctype html><html><body><figure data-pharos-chart="waterfall">${'<script type="application/json"><figcaption></script>'.repeat(12_000)}</figure></body></html>`;
    const tMany = Date.now();
    const manyRes = validateReportCharts(manyScriptsAndCaptions);
    const interleavedRes = validateReportCharts(interleavedScriptsCaptions);
    expect(Date.now() - tMany, 'many scripts + captions regressed to quadratic time').toBeLessThan(500);
    expect(manyRes.ok).toBe(false);
    expect(interleavedRes.ok).toBe(false);
    if (!manyRes.ok) expect(manyRes.errors[0]).toMatch(/found 12000/);

    // 3. Report-wide error cap: 50 invalid charts never produce 1,300 errors
    const badChunk = `<figure data-pharos-chart="quadrant"><script type="application/json">${JSON.stringify({
      xAxis: { label: 'X', min: 100, max: 0 },
      yAxis: { label: 'Y', min: 100, max: 0 },
      quadrants: { topLeft: 'A', topRight: 'B', bottomLeft: 'C', bottomRight: 'D' },
      highlight: 'Nope',
      items: Array.from({ length: 10 }, (_, i) => ({ label: `P${i}`, x: 500, y: 500 })),
    })}</script></figure>`;
    const fiftyBad = `<!doctype html><html><body>${badChunk.repeat(50)}</body></html>`;
    const floodRes = validateReportCharts(fiftyBad);
    expect(floodRes.ok).toBe(false);
    if (!floodRes.ok) {
      expect(floodRes.errors.length).toBeLessThanOrEqual(26);
      expect(floodRes.errors[floodRes.errors.length - 1]).toMatch(/more chart validation issues/);
    }

    // 4. Plan-bars rejects dependency cycles (2-node and 3-node)
    const twoCycle = parseChartSpec('plan-bars', {
      items: [
        { key: 'a', label: 'Task A', start: '2026-12-01', end: '2026-12-03', dependsOn: ['b'] },
        { key: 'b', label: 'Task B', start: '2026-12-04', end: '2026-12-06', dependsOn: ['a'] },
      ],
    });
    expect(twoCycle.ok).toBe(false);
    if (!twoCycle.ok) expect(twoCycle.errors.some((e) => /form a cycle/.test(e))).toBe(true);

    const threeCycle = parseChartSpec('plan-bars', {
      items: [
        { key: 'a', label: 'A', date: '2026-12-01', dependsOn: ['c'] },
        { key: 'b', label: 'B', date: '2026-12-02', dependsOn: ['a'] },
        { key: 'c', label: 'C', date: '2026-12-03', dependsOn: ['b'] },
      ],
    });
    expect(threeCycle.ok).toBe(false);
    if (!threeCycle.ok) expect(threeCycle.errors.some((e) => /form a cycle/.test(e))).toBe(true);

    // 5. Historical years 0001-0099 accepted cleanly (no JS 1900+ mapping bug) and year 0000 rejected
    expect(isValidIsoDate('0050-01-01')).toBe(true);
    expect(isValidIsoDate('0001-01-01')).toBe(true);
    expect(isValidIsoDate('0000-01-01')).toBe(false);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    const earlyPlan = parseChartSpec('plan-bars', {
      items: [
        { key: 'a', label: 'Early', start: '0050-01-01', end: '0050-01-10' },
        { key: 'b', label: 'Next year', date: '0051-02-01', dependsOn: ['a'] },
      ],
    });
    expect(earlyPlan.ok).toBe(true);
    if (earlyPlan.ok) {
      const earlySvg = renderChartSvg(earlyPlan.value);
      expect(earlySvg).not.toContain('NaN');
      expect(earlySvg).toContain('Feb 1 &#39;51');
      expect(earlySvg).toMatch(/(?:Jan|Feb|Mar|Apr|May|Jun) &#39;50/);
    }

    // 6. Sankey rejects explicit node.column that incoming flows would push later (no silent override)
    const badColSankey = parseChartSpec('sankey', {
      nodes: [
        { key: 'a', label: 'Start' },
        { key: 'mid', label: 'Middle' },
        { key: 'end', label: 'End', column: 1 },
      ],
      flows: [
        { from: 'a', to: 'mid', value: 10 },
        { from: 'mid', to: 'end', value: 10 },
      ],
    });
    expect(badColSankey.ok).toBe(false);
    if (!badColSankey.ok) {
      expect(badColSankey.errors.some((e) => /specifies column 1.*require at least column 2/.test(e))).toBe(true);
    }
  });

  it('extracts canonical table data and auto-links chart source fileIds while ignoring inert code blocks', () => {
    const wf = parseChartSpec('waterfall', {
      title: 'Net Revenue Bridge',
      start: { label: 'Q1 Base', value: 100 },
      steps: [
        { label: 'New Sales', value: 40, note: 'Enterprise ramp' },
        { label: 'Churn', value: -15 },
      ],
      prefix: '$',
      suffix: 'K',
      sources: [
        { fileId: 'file_q1_ledger', label: 'Q1 Revenue Ledger CSV' },
        { label: 'Internal CRM export' },
      ],
    });
    expect(wf.ok).toBe(true);
    if (wf.ok) {
      const table = extractChartTableData(wf.value);
      expect(table.columns.map((c) => c.label)).toEqual(['Step', 'Kind', 'Change', 'Total', 'Note']);
      expect(table.rows[0]).toEqual(['Q1 Base', 'Start', '—', '$100K', '']);
      expect(table.rows[1]).toEqual(['New Sales', 'Delta', '+$40K', '$140K', 'Enterprise ramp']);
      expect(table.rows[2]).toEqual(['Churn', 'Delta', '−$15K', '$125K', '']);
      expect(table.rows[3]).toEqual(['Total', 'Total', '—', '$125K', '']);
      expect(table.sources).toEqual([
        { fileId: 'file_q1_ledger', label: 'Q1 Revenue Ledger CSV' },
        { label: 'Internal CRM export' },
      ]);
    }

    const html = `<main class="page pharos-editorial">
      <h1>Bridge</h1>
      <figure data-pharos-chart="dumbbell">
        <script type="application/json">{
          "firstLabel": "v0.3",
          "secondLabel": "v0.4",
          "suffix": "ms",
          "items": [{ "label": "Boot", "first": 420, "second": 180 }],
          "sources": [{ "fileId": "file_live_bench", "label": "Benchmarks" }]
        }</script>
      </figure>
      <pre><figure data-pharos-chart="dumbbell">{"items":[{"label":"Doc","first":1,"second":2}],"sources":[{"fileId":"file_inert_doc","label":"Example"}]}</figure></pre>
    </main>`;
    const refs = extractReportReferences(html);
    expect(refs.fileIds).toContain('file_live_bench');
    expect(refs.fileIds).not.toContain('file_inert_doc');
  });

  it('lays out vertical/horizontal grouped/stacked bars and multi-series lines with 0 overlaps and Chart/Table/Sources switcher', () => {
    // 1. Grouped vertical bar + negative values + stacked vertical bar
    const groupedBar = parseChartSpec('bar', {
      title: 'Quarterly Revenue vs Cost',
      orientation: 'vertical',
      mode: 'grouped',
      prefix: '$',
      suffix: 'K',
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [
        { label: 'Revenue', values: [120, 145, 180, 210] },
        { label: 'Cost', values: [95, 102, 118, 130] },
      ],
    });
    expect(groupedBar.ok).toBe(true);
    if (groupedBar.ok) {
      const scene = layoutChart(groupedBar.value);
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, 'bar:grouped:items', false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, 'bar:grouped:labels', true);
      const table = extractChartTableData(groupedBar.value);
      expect(table.columns.map((c) => c.label)).toEqual(['Category', 'Revenue', 'Cost']);
      expect(table.rows[3]).toEqual(['Q4', '$210K', '$130K']);
    }

    const stackedBar = parseChartSpec('bar', {
      orientation: 'horizontal',
      mode: 'stacked',
      categories: ['Core', 'Web', 'Desktop'],
      series: [
        { label: 'Passed', values: [112, 68, 28] },
        { label: 'Added', values: [18, 9, 4] },
      ],
    });
    expect(stackedBar.ok).toBe(true);
    if (stackedBar.ok) {
      const scene = layoutChart(stackedBar.value);
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, 'bar:stacked:items', false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, 'bar:stacked:labels', true);
      const table = extractChartTableData(stackedBar.value);
      expect(table.columns.map((c) => c.label)).toEqual(['Category', 'Passed', 'Added', 'Total']);
      expect(table.rows[0]).toEqual(['Core', '112', '18', '130']);
    }

    // 2. Multi-series line chart with null gaps AND 4 series terminating at the exact same value (end-label relaxation!)
    const denseLine = parseChartSpec('line', {
      title: 'Convergence Test',
      labels: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'],
      suffix: '%',
      series: [
        { label: 'Alpha Team', values: [40, 55, 62, 70, 75, 80] },
        { label: 'Beta Team', values: [30, 48, null, 68, 76, 80] },
        { label: 'Gamma Team', values: [20, 42, 58, 66, 78, 80] },
        { label: 'Delta Team', values: [60, 65, 70, 72, 79, 80] },
      ],
    });
    expect(denseLine.ok).toBe(true);
    if (denseLine.ok) {
      const scene = layoutChart(denseLine.value);
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, 'line:dense:items', false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, 'line:dense:labels', true);
      const table = extractChartTableData(denseLine.value);
      expect(table.rows[2]).toEqual(['W3', '62%', '—', '58%', '70%']);
    }

    // 3. Built-in Chart / Table / Sources switcher compiles cleanly with ARIA IDs & clickable data-file-id button
    const compiledBar = compileReportCharts(
      wrapEditorialHtml(
        `<figure data-pharos-chart="bar">${JSON.stringify(VALID_CHART_SPECS.bar)}<figcaption>FIG. 1 · Latency</figcaption></figure>`,
      ),
    );
    expect(compiledBar).toContain('data-ch-tab="chart"');
    expect(compiledBar).toContain('data-ch-tab="table"');
    expect(compiledBar).toContain('data-ch-tab="sources"');
    expect(compiledBar).toContain('aria-controls="pharos-ch-1-panel-table"');
    expect(compiledBar).toContain('aria-labelledby="pharos-ch-1-tab-table"');
    expect(compiledBar).toContain('Sources (2)');
    expect(compiledBar).toContain('id="pharos-ch-1-panel-table"');
    expect(compiledBar).toContain('data-file-id="file_bench_csv"');
    expect(compiledBar).toContain('<table class="pharos-ch-table"');

    // 4. Line chart edge cases: 2 ISO-date X-labels, one-sided yMin > data, isolated observation on > 16 points, focus ring
    const isoLine = parseChartSpec('line', {
      xLabels: ['2026-01-01', '2026-02-01'],
      yMin: 10,
      series: [{ label: 'Baseline', values: [1, 2] }],
    });
    expect(isoLine.ok).toBe(true);
    if (isoLine.ok) {
      const scene = layoutChart(isoLine.value);
      expect(scene.type === 'line' && scene.xTicks.length).toBe(2);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, 'line:iso:labels', true);
      expect(renderChartSvg(isoLine.value, {}, scene)).toContain('pharos-ch-ring');
    }

    const sparseLongLine = parseChartSpec('line', {
      xLabels: Array.from({ length: 20 }, (_, i) => `D${i + 1}`),
      series: [
        {
          label: 'Pulse',
          values: [null, null, 5, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, 12, 14],
        },
      ],
    });
    expect(sparseLongLine.ok).toBe(true);
    if (sparseLongLine.ok) {
      const svg = renderChartSvg(sparseLongLine.value);
      // Isolated observation at D3 (value 5) must still render a dot even with 20 X points
      expect(svg).toContain('D3: 5');
    }

    // 5. bar-table alias (`items`), negative values, sorting parity & extreme range checks
    const negBarTable = parseChartSpec('bar-table', {
      labelHeading: 'Metric',
      valueHeading: 'Delta',
      extraColumns: ['Impact'],
      sort: 'desc',
      suffix: '%',
      items: [
        { label: 'Cold start', value: -34, extra: ['Faster'] },
        { label: 'Cache hits', value: 62, tone: 'accent', extra: ['Higher'] },
      ],
    });
    expect(negBarTable.ok).toBe(true);
    if (negBarTable.ok) {
      const scene = layoutChart(negBarTable.value);
      expect(scene.type).toBe('bar-table');
      if (scene.type === 'bar-table') {
        expect(scene.rows.map((r) => r.label)).toEqual(['Cache hits', 'Cold start']);
        expect(scene.zeroX).not.toBeNull();
        expect(scene.rows[0]!.barX).toBeGreaterThanOrEqual(scene.zeroX!);
        expect(scene.rows[1]!.barX + scene.rows[1]!.barW).toBeLessThanOrEqual(scene.zeroX! + 0.05);
      }
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, 'bar-table:neg:items', false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, 'bar-table:neg:labels', true);
      const table = extractChartTableData(negBarTable.value);
      expect(table.columns.map((c) => c.label)).toEqual(['Metric', 'Delta', 'Impact']);
      expect(table.rows[0]).toEqual(['Cache hits', '62%', 'Higher']);
      expect(table.rows[1]).toEqual(['Cold start', '−34%', 'Faster']);
      const svg = renderChartSvg(negBarTable.value);
      expect(svg).toContain('pharos-ch-ring');
      expect(PHAROS_CHART_STYLE).toContain('.pharos-ch-item[data-ch-dim="1"]:not(:focus-visible)');
    }

    // 6. bar-table tiny negative against huge positive + 1e15 compaction/non-overlap
    const extremeBarTable = parseChartSpec('bar-table', {
      labelHeading: 'Candidate',
      valueHeading: 'Volume',
      extraColumns: ['Tier', 'Region', 'SLA'],
      rows: [
        { label: 'Tiny dip', value: -1, extra: ['Low', 'US', '99.9%'] },
        { label: 'Scale peak', value: 1e15, tone: 'accent', extra: ['High', 'Global', '99.99%'] },
      ],
    });
    expect(extremeBarTable.ok).toBe(true);
    if (extremeBarTable.ok) {
      const scene = layoutChart(extremeBarTable.value);
      expect(scene.type).toBe('bar-table');
      if (scene.type === 'bar-table') {
        expect(scene.zeroX).not.toBeNull();
        const negRow = scene.rows[0]!;
        const posRow = scene.rows[1]!;
        // Negative min-width bar stays anchored at zero and never enters positive territory
        expect(negRow.barX + negRow.barW).toBeLessThanOrEqual(scene.zeroX! + 0.05);
        expect(negRow.barX).toBeGreaterThanOrEqual(scene.barLeft - 0.05);
        expect(posRow.barX).toBeGreaterThanOrEqual(scene.zeroX! - 0.05);
        // Compacted 1e15 value label must not overlap the bar track
        const peakValBox = scene.labelBoxes.find((b) => b.id === `bt-val:${posRow.key}`);
        expect(peakValBox).toBeDefined();
        expect(peakValBox!.x).toBeGreaterThanOrEqual(scene.barRight);
      }
      assertBoxesValid(scene.itemBoxes, scene.width, scene.height, 'bar-table:extreme:items', false);
      assertBoxesValid(scene.labelBoxes, scene.width, scene.height, 'bar-table:extreme:labels', true);
    }

    // 7. bar-table long prefix preserves numeric display + full aria/tooltip text
    const longPrefixBarTable = parseChartSpec('bar-table', {
      labelHeading: 'Option',
      valueHeading: 'Cost',
      prefix: 'Estimated annual cost $',
      rows: [{ label: 'Managed Postgres', value: 42500 }],
    });
    expect(longPrefixBarTable.ok).toBe(true);
    if (longPrefixBarTable.ok) {
      const scene = layoutChart(longPrefixBarTable.value);
      expect(scene.type).toBe('bar-table');
      if (scene.type === 'bar-table') {
        expect(scene.rows[0]!.valueText).toBe('42.5K');
        expect(scene.rows[0]!.fullValueText).toBe('Estimated annual cost $42,500');
      }
      const svg = renderChartSvg(longPrefixBarTable.value);
      expect(svg).toContain('aria-label="Managed Postgres: Estimated annual cost $42,500"');
      expect(svg).toContain('>42.5K</text>');
    }
  });
});
