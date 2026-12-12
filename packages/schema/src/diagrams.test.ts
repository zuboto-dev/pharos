import { describe, expect, it } from 'vitest';
import {
  DIAGRAM_TYPES,
  PHAROS_DIAGRAM_STYLE,
  PHAROS_DIAGRAM_STYLE_MARKER,
  PHAROS_EDITORIAL_BASE,
  SYSTEM_KINDS,
  compileReportDiagrams,
  diagramFocusEdges,
  focusSets,
  layoutDiagram,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  parseDiagramSpec,
  renderDiagramSvg,
  validateReportDiagrams,
  validateVisualReportHtml,
  withPharosFrameStyle,
  type DiagramBox,
  type DiagramType,
  type TypedDiagramSpec,
} from './index.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function assertNoBoxOverlaps(boxes: readonly DiagramBox[], label: string): void {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
      const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
      expect(overlapX && overlapY, `${label}: boxes "${a.key}" and "${b.key}" overlapped`).toBe(
        false,
      );
    }
  }
}

const VALID_SPECS: Record<DiagramType, Record<string, unknown>> = {
  flow: {
    title: 'Request review flow',
    nodes: [
      { key: 'ask', label: 'Agent submits', kind: 'terminal' },
      { key: 'rule', label: 'Rule covers it?', kind: 'decision' },
      { key: 'desk', label: 'Owner review', description: 'Waits for decision' },
      { key: 'log', label: 'Audit log', kind: 'data' },
    ],
    edges: [
      { from: 'ask', to: 'rule' },
      { from: 'rule', to: 'desk', label: 'No' },
      { from: 'rule', to: 'log', label: 'Yes', style: 'dashed' },
      { from: 'desk', to: 'log' },
    ],
    direction: 'right',
    groups: [{ key: 'core', label: 'Review path', nodes: ['rule', 'desk', 'log'] }],
  },
  sequence: {
    title: 'Approval handshake',
    actors: [
      { key: 'agent', label: 'Agent' },
      { key: 'hub', label: 'Pharos' },
      { key: 'owner', label: 'Owner' },
    ],
    steps: [
      { from: 'agent', to: 'hub', label: 'ask_decision' },
      { from: 'hub', to: 'hub', label: 'Validate schema' },
      { from: 'hub', to: 'owner', label: 'Show card', style: 'async' },
      { from: 'owner', to: 'hub', label: 'Choose option', note: 'Captured with timestamp' },
      { from: 'hub', to: 'agent', label: 'Return choice', style: 'return' },
    ],
  },
  schema: {
    title: 'Project data model',
    tables: [
      {
        key: 'stage',
        label: 'Stage',
        fields: [
          { name: 'id', type: 'text', key: 'primary' },
          { name: 'title', type: 'text' },
        ],
      },
      {
        key: 'task',
        label: 'Task',
        fields: [
          { name: 'id', type: 'text', key: 'primary' },
          { name: 'stage_id', type: 'text', key: 'foreign', references: 'stage' },
          { name: 'status', type: 'text' },
        ],
      },
    ],
  },
  state: {
    title: 'Release lifecycle',
    states: [
      { key: 'draft', label: 'Draft', kind: 'start' },
      { key: 'checking', label: 'Checking', current: true },
      { key: 'shipped', label: 'Shipped', kind: 'end' },
      { key: 'returned', label: 'Returned', kind: 'end', description: 'Needs changes' },
    ],
    moves: [
      { from: 'draft', to: 'checking', label: 'Submit' },
      { from: 'checking', to: 'checking', label: 'Re-run checks' },
      { from: 'checking', to: 'shipped', label: 'All pass' },
      { from: 'checking', to: 'returned', label: 'Check fails', style: 'dashed' },
    ],
  },
  systems: {
    title: 'Local architecture',
    systems: SYSTEM_KINDS.map((kind) => ({
      key: `sys_${kind}`,
      label: `Node ${kind}`,
      kind,
      ...(kind === 'server' ? { description: 'Primary worker' } : {}),
    })),
    connections: [
      { from: 'sys_laptop', to: 'sys_browser', label: 'UI' },
      { from: 'sys_browser', to: 'sys_server', label: 'HTTP', direction: 'both' },
      { from: 'sys_server', to: 'sys_database', label: 'SQL' },
      { from: 'sys_server', to: 'sys_queue', label: 'Jobs', direction: 'none' },
      { from: 'sys_server', to: 'sys_cloud', label: 'Backup', style: 'dashed' },
      { from: 'sys_person', to: 'sys_phone', label: 'Reads' },
      { from: 'sys_desktop', to: 'sys_server', label: 'CLI' },
    ],
    zones: [
      {
        key: 'private',
        label: 'Local zone',
        systems: ['sys_browser', 'sys_server', 'sys_database', 'sys_queue'],
      },
    ],
  },
  tree: {
    title: 'Release gate tree',
    nodes: [
      { key: 'visible', label: 'User visible?', kind: 'question' },
      { key: 'external', label: 'Touches external API?', kind: 'question' },
      { key: 'auto', label: 'Ship now', kind: 'outcome', tone: 'good' },
      { key: 'peer', label: 'Peer review', kind: 'outcome', tone: 'neutral' },
      { key: 'owner', label: 'Wait for owner', kind: 'outcome', tone: 'bad' },
    ],
    branches: [
      { from: 'visible', to: 'auto', label: 'No' },
      { from: 'visible', to: 'external', label: 'Yes' },
      { from: 'external', to: 'peer', label: 'No' },
      { from: 'external', to: 'owner', label: 'Yes' },
    ],
  },
  ideas: {
    title: 'What slows releases',
    centre: { label: 'Slow releases' },
    ideas: [
      { key: 'tests', label: 'Tests' },
      { key: 'flaky', label: 'Flaky checks', parent: 'tests' },
      { key: 'slow', label: 'Long suites', parent: 'tests' },
      { key: 'deep', label: 'Cold cache', parent: 'slow' },
      { key: 'people', label: 'Reviews' },
      { key: 'queue', label: 'Waiting in queue', parent: 'people' },
      { key: 'deploy', label: 'Rollout' },
    ],
  },
  screens: {
    title: 'Checkout screens',
    screens: [
      { key: 'cart', label: 'Cart', frame: 'phone' },
      {
        key: 'pay',
        label: 'Pay',
        description: 'Saved card',
        frame: 'phone',
        figure: { src: TINY_PNG_DATA_URI, alt: 'Payment screen preview' },
      },
      { key: 'receipt', label: 'Receipt', frame: 'desktop' },
    ],
    arrows: [
      { from: 'cart', to: 'pay', label: 'Tap Checkout' },
      { from: 'pay', to: 'receipt', label: 'Tap Pay', style: 'dashed' },
    ],
  },
};

function wrapEditorialHtml(bodyInner: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Diagram Kit Report</title></head>
<body>
<main class="page pharos-editorial">
<h1>Automated checks pass across every report diagram</h1>
<p class="lead">Declarative diagrams compile deterministically with zero custom styles.</p>
<div class="kpis">
  <div class="kpi"><div class="val">8</div><div class="lab">Diagram types</div></div>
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

describe('Report Diagram Kit (8 declarative diagram types)', () => {
  it('validates, lays out without overlaps, and deterministically compiles all 8 diagram types', () => {
    expect(DIAGRAM_TYPES).toEqual([
      'flow',
      'sequence',
      'schema',
      'state',
      'systems',
      'tree',
      'ideas',
      'screens',
    ]);

    for (const type of DIAGRAM_TYPES) {
      const parsed = parseDiagramSpec(type, VALID_SPECS[type]);
      expect(parsed.ok, `parseDiagramSpec(${type}) failed`).toBe(true);
      if (!parsed.ok) continue;

      const scene = layoutDiagram(parsed.value);
      expect(scene.width).toBeGreaterThan(0);
      expect(scene.height).toBeGreaterThan(0);
      expect(scene.boxes.length).toBeGreaterThan(0);
      assertNoBoxOverlaps(scene.boxes, type);

      const svg1 = renderDiagramSvg(parsed.value, { diagramIndex: 0 }, scene);
      const svg2 = renderDiagramSvg(parsed.value, { diagramIndex: 0 }, scene);
      expect(svg1).toBe(svg2);
      expect(svg1).toContain(`data-dg-type="${type}"`);
      expect(svg1).toContain('data-pharos-dg="1"');
      expect(svg1).not.toMatch(/https?:\/\//i);

      // Every <rect> in compiled SVG stays within Swiss <= 4 px corner budget
      for (const m of svg1.matchAll(/<rect\b([^>]*)>/gi)) {
        for (const r of (m[1] ?? '').matchAll(/\br[xy]\s*=\s*["']?\s*(\d*\.?\d+)/gi)) {
          expect(Number(r[1]), `${type} SVG rect corner > 4px`).toBeLessThanOrEqual(4);
        }
      }

      // Test both <script type="application/json"> and raw JSON forms inside <figure>
      const scriptForm = wrapEditorialHtml(
        `<figure id="fig-${type}" data-pharos-diagram="${type}">
          <script type="application/json">${JSON.stringify(VALID_SPECS[type])}</script>
          <figcaption>FIG. 1 · ${type} diagram</figcaption>
        </figure>`,
      );
      const rawForm = wrapEditorialHtml(
        `<figure class="wide" data-pharos-diagram="${type}">
          ${JSON.stringify(VALID_SPECS[type])}
          <figcaption>FIG. 1 · ${type} diagram</figcaption>
        </figure>`,
      );

      expect(validateVisualReportHtml(scriptForm)).toEqual({ ok: true });
      expect(validateVisualReportHtml(rawForm)).toEqual({ ok: true });
      expect(validateReportDiagrams(scriptForm)).toEqual({ ok: true, count: 1 });
      expect(validateReportDiagrams(rawForm)).toEqual({ ok: true, count: 1 });

      const compiledScript = compileReportDiagrams(scriptForm);
      const compiledRaw = compileReportDiagrams(rawForm);

      expect(compiledScript).toContain('data-pharos-diagram-compiled="1"');
      expect(compiledScript).toContain(`id="fig-${type}"`);
      expect(compiledScript).toContain('class="pharos-dg"');
      expect(compiledScript).toContain(`<figcaption>FIG. 1 · ${type} diagram</figcaption>`);
      expect(compiledScript).toContain(PHAROS_DIAGRAM_STYLE_MARKER);
      expect(compiledRaw).toContain('class="wide pharos-dg"');
      expect(compiledRaw).toContain(`data-dg-type="${type}"`);

      // Strictly idempotent
      expect(compileReportDiagrams(compiledScript)).toBe(compiledScript);

      // Zero linter warnings on BOTH uncompiled and compiled (withPharosFrameStyle) reports
      const uncompiledLint = lintVisualReportHtml(scriptForm, {
        takeaway: 'All eight declarative diagram types render cleanly with zero custom CSS.',
      });
      expect(uncompiledLint.warnings, `uncompiled ${type} warnings`).toEqual([]);
      expect(uncompiledLint.metrics.hasSvg).toBe(true);

      const framed = withPharosFrameStyle(scriptForm);
      expect(withPharosFrameStyle(framed)).toBe(framed);
      const compiledLint = lintVisualReportHtml(framed, {
        takeaway: 'All eight declarative diagram types render cleanly with zero custom CSS.',
      });
      expect(compiledLint.warnings, `compiled ${type} warnings`).toEqual([]);
      expect(compiledLint.metrics.hasSvg).toBe(true);
    }
  });

  it('supports US "center" alias and tree layout for ideas, down direction for flow, and caption-before-JSON', () => {
    const html = wrapEditorialHtml(`
      <figure data-pharos-diagram="ideas">
        <figcaption>Top caption</figcaption>
        <script type="application/json">
          {"center":{"label":"Core"},"ideas":[{"key":"a","label":"Branch A"}],"layout":"tree"}
        </script>
      </figure>
      <figure data-pharos-diagram="flow">
        {"nodes":[{"key":"a","label":"Start"},{"key":"b","label":"End"}],"edges":[{"from":"a","to":"b"}],"direction":"down"}
      </figure>
    `);
    expect(validateReportDiagrams(html)).toEqual({ ok: true, count: 2 });
    const compiled = compileReportDiagrams(html);
    const capIdx = compiled.indexOf('<figcaption>Top caption</figcaption>');
    const svgIdx = compiled.indexOf('data-dg-type="ideas"');
    expect(capIdx).toBeGreaterThan(-1);
    expect(capIdx).toBeLessThan(svgIdx);
    expect(compiled).toContain('data-dg-type="flow"');
  });

  it('rejects malformed JSON, unknown types, broken references, and schema violations with actionable errors', () => {
    // Unknown type
    const badType = validateReportDiagrams('<figure data-pharos-diagram="flowchart">{}</figure>');
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.errors[0]).toMatch(/Unknown diagram type "flowchart"/);
      expect(badType.errors[0]).toMatch(
        /flow, sequence, schema, state, systems, tree, ideas, screens/,
      );
    }

    // Invalid JSON
    const badJson = validateReportDiagrams(
      '<figure data-pharos-diagram="flow">{ "nodes": [ broken }</figure>',
    );
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.errors[0]).toMatch(/Invalid JSON/);

    // Empty payload
    const empty = validateReportDiagrams(
      '<figure data-pharos-diagram="flow"><figcaption>Empty</figcaption></figure>',
    );
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.errors[0]).toMatch(/Missing JSON spec/);

    // Unclosed figure
    const unclosed = validateReportDiagrams('<figure data-pharos-diagram="flow">{"nodes":[]}');
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) expect(unclosed.errors[0]).toMatch(/Unclosed <figure/);

    // Wrong script type
    const badScript = validateReportDiagrams(
      '<figure data-pharos-diagram="flow"><script type="text/javascript">{}</script></figure>',
    );
    expect(badScript.ok).toBe(false);
    if (!badScript.ok) expect(badScript.errors[0]).toMatch(/type="application\/json"/);

    // Broken reference in flow lists known keys
    const badRef = parseDiagramSpec('flow', {
      nodes: [{ key: 'a', label: 'A' }],
      edges: [{ from: 'a', to: 'missing' }],
    });
    expect(badRef.ok).toBe(false);
    if (!badRef.ok) {
      expect(badRef.errors[0]).toContain('edges[0].to');
      expect(badRef.errors[0]).toContain('missing');
      expect(badRef.errors[0]).toContain('its boxes: a');
    }

    // State diagram semantic errors: two current states & move from end state & duplicate self-loop
    const badState = parseDiagramSpec('state', {
      states: [
        { key: 'a', label: 'A', current: true },
        { key: 'b', label: 'B', current: true, kind: 'end' },
      ],
      moves: [
        { from: 'b', to: 'a' },
        { from: 'a', to: 'a', label: 'Retry 1' },
        { from: 'a', to: 'a', label: 'Retry 2' },
      ],
    });
    expect(badState.ok).toBe(false);
    if (!badState.ok) {
      expect(badState.errors.some((e) => /Two states are marked current/.test(e))).toBe(true);
      expect(badState.errors.some((e) => /is an end state/.test(e))).toBe(true);
      expect(badState.errors.some((e) => /two moves back to itself/.test(e))).toBe(true);
    }

    // Decision tree semantic errors: branch from outcome, two branches to same target, question with tone
    const badTree = parseDiagramSpec('tree', {
      nodes: [
        { key: 'q', label: 'Q?', kind: 'question', tone: 'good' },
        { key: 'o', label: 'Out', kind: 'outcome' },
      ],
      branches: [
        { from: 'q', to: 'o', label: 'A' },
        { from: 'q', to: 'o', label: 'B' },
        { from: 'o', to: 'q', label: 'Loop' },
      ],
    });
    expect(badTree.ok).toBe(false);
    if (!badTree.ok) {
      expect(badTree.errors.some((e) => /is an outcome/.test(e))).toBe(true);
      expect(badTree.errors.some((e) => /Two branches reach/.test(e))).toBe(true);
      expect(badTree.errors.some((e) => /has a tone/.test(e))).toBe(true);
    }

    // Ideas depth > 3 and cycle
    const tooDeepIdeas = parseDiagramSpec('ideas', {
      centre: { label: 'Root' },
      ideas: [
        { key: 'l1', label: 'L1' },
        { key: 'l2', label: 'L2', parent: 'l1' },
        { key: 'l3', label: 'L3', parent: 'l2' },
        { key: 'l4', label: 'L4', parent: 'l3' },
      ],
    });
    expect(tooDeepIdeas.ok).toBe(false);
    if (!tooDeepIdeas.ok) expect(tooDeepIdeas.errors[0]).toMatch(/3 levels deep/);

    // Screens reject external URLs and SVG data URIs
    const extScreen = parseDiagramSpec('screens', {
      screens: [
        {
          key: 's1',
          label: 'Home',
          figure: { src: 'https://example.com/screen.png', alt: 'Home' },
        },
      ],
      arrows: [],
    });
    expect(extScreen.ok).toBe(false);
    if (!extScreen.ok) expect(extScreen.errors[0]).toMatch(/data:image\/\(png\|jpeg\|webp\|gif\)/);

    const svgScreen = parseDiagramSpec('screens', {
      screens: [
        {
          key: 's1',
          label: 'Home',
          figure: { src: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', alt: 'Home' },
        },
      ],
      arrows: [],
    });
    expect(svgScreen.ok).toBe(false);

    // Ignores <figure data-pharos-diagram> inside HTML comments or <script> strings
    const commentAndScript = `<!doctype html><html><body>
      <!-- <figure data-pharos-diagram="broken">{invalid</figure> -->
      <script>var s = '<figure data-pharos-diagram="broken">{invalid</figure>';</script>
      <p>Clean</p>
    </body></html>`;
    expect(validateReportDiagrams(commentAndScript)).toEqual({ ok: true, count: 0 });
  });

  it('escapes HTML/XML metacharacters across all text slots to prevent XSS', () => {
    const xssPayload = `<img src=x onerror="alert('xss')"> & "quotes"`;
    const jsonText = JSON.stringify({
      title: xssPayload,
      nodes: [
        { key: 'n1', label: xssPayload, description: `<script>evil()</script>` },
        { key: 'n2', label: 'Safe' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: `<b>edge</b> & 'ok'` }],
      groups: [{ key: 'g1', label: `<em>group</em>`, nodes: ['n1', 'n2'] }],
    }).replaceAll('</script>', '<\\/script>');
    const html = wrapEditorialHtml(`
      <figure data-pharos-diagram="flow">
        <script type="application/json">${jsonText}</script>
      </figure>
    `);

    expect(validateReportDiagrams(html)).toEqual({ ok: true, count: 1 });
    const compiled = compileReportDiagrams(html);
    expect(compiled).toContain('data-pharos-diagram-compiled="1"');
    expect(compiled).not.toContain('<img src=x');
    expect(compiled).not.toContain('<script>evil()');
    expect(compiled).not.toContain('<b>edge</b>');
    expect(compiled).not.toContain('<em>group</em>');
    expect(compiled).toContain('&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;');
    expect(compiled).toContain('&lt;script&gt;evil()&lt;/script&gt;');
  });

  it('enforces dark-mode token parity and Swiss rules on PHAROS_DIAGRAM_STYLE and new .pharos-editorial helpers', () => {
    // Check light & dark token parity and >= 4.5:1 contrast on PHAROS_DIAGRAM_STYLE
    const light = /:where\(\.pharos-dg\)\{([^}]*)\}/.exec(PHAROS_DIAGRAM_STYLE)![1]!;
    const dark = /:where\(html\.dark \.pharos-dg\)\{([^}]*)\}/.exec(PHAROS_DIAGRAM_STYLE)![1]!;

    for (const tokenName of [
      'dg-bg',
      'dg-surface',
      'dg-subtle',
      'dg-ink',
      'dg-mute',
      'dg-faint',
      'dg-rule',
      'dg-border',
      'dg-line',
      'dg-accent',
      'dg-warn',
      'dg-danger',
      'dg-ok',
    ]) {
      expect(light).toContain(`--${tokenName}:`);
      expect(dark).toContain(`--${tokenName}:`);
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
    for (const name of ['dg-ink', 'dg-mute', 'dg-faint', 'dg-accent', 'dg-warn', 'dg-danger']) {
      expect(contrast(extractHex(light, name), '#ffffff'), `light ${name}`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrast(extractHex(dark, name), '#141414'), `dark ${name}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }

    // Swiss rules on PHAROS_DIAGRAM_STYLE: only 400/600/700 weights, no uppercase, no positive tracking
    const dgWeights = new Set(
      [...PHAROS_DIAGRAM_STYLE.matchAll(/font-weight:(\d+)/g)].map((m) => m[1]),
    );
    for (const w of dgWeights) expect(['400', '600', '700']).toContain(w);
    expect(PHAROS_DIAGRAM_STYLE).not.toMatch(/text-transform/);

    // Semantic layout helpers exist in PHAROS_EDITORIAL_BASE, strictly scoped with :where(.pharos-editorial ...)
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial .compare)');
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial .steps)');
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial .steps>li)::before');
    expect(PHAROS_EDITORIAL_BASE).not.toMatch(/:where\([^)]*::(?:before|after)/);
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial .callout)');
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial .honesty)');

    // A full zero-CSS report using ALL 4 semantic helpers + a declarative diagram gets 0 linter warnings
    const fastPathReport = wrapEditorialHtml(`
      <figure data-pharos-diagram="flow">
        <script type="application/json">${JSON.stringify(VALID_SPECS.flow)}</script>
        <figcaption>FIG. 1 · Request review path</figcaption>
      </figure>
      <div class="compare">
        <div><h3>Option A</h3><p>Keep existing gate.</p></div>
        <div><h3>Option B</h3><p>Automate low-risk checks.</p></div>
      </div>
      <ol class="steps">
        <li><strong>Approve policy</strong> in Decisions.</li>
        <li><strong>Run verification</strong> across all packages.</li>
      </ol>
      <div class="callout warn"><strong>Waiting on owner:</strong> choose one rollout track.</div>
      <div class="honesty"><strong>Evidence limits:</strong> timing measured on local runs only.</div>
    `);

    expect(
      lintVisualReportHtml(fastPathReport, {
        takeaway: 'Zero-CSS report with declarative diagram and semantic helpers passes cleanly.',
      }).warnings,
    ).toEqual([]);
    expect(
      lintVisualReportHtml(withPharosFrameStyle(fastPathReport), {
        takeaway: 'Zero-CSS report with declarative diagram and semantic helpers passes cleanly.',
      }).warnings,
    ).toEqual([]);

    // Light-only report with a declarative diagram keeps light-only frame protection
    const lightOnlyDiagram = `<!doctype html><html><head><style>body{color:#111}</style></head><body><figure data-pharos-diagram="flow">${JSON.stringify(VALID_SPECS.flow)}</figure></body></html>`;
    const framedLight = withPharosFrameStyle(lightOnlyDiagram);
    expect(framedLight).toContain('html.dark,html.dark body{background-color:#ffffff}');
    expect(framedLight).toContain('html.dark .pharos-dg{--dg-bg:#ffffff;');
    expect(withPharosFrameStyle(framedLight)).toBe(framedLight);
  });

  it('emits accurate click-to-focus reachability attributes and bridge script wiring', () => {
    // Diamond-plus-side-branch flow: a -> b -> d and a -> c -> d; selecting b excludes c
    const typed: TypedDiagramSpec = {
      type: 'flow',
      spec: {
        nodes: [
          { key: 'a', label: 'Start' },
          { key: 'b', label: 'Left branch' },
          { key: 'c', label: 'Right branch' },
          { key: 'd', label: 'End' },
        ],
        edges: [
          { from: 'a', to: 'b' },
          { from: 'b', to: 'd' },
          { from: 'a', to: 'c' },
          { from: 'c', to: 'd' },
        ],
      },
    };

    const edges = diagramFocusEdges(typed);
    const bright = focusSets(['a', 'b', 'c', 'd'], edges, 'b');
    expect([...bright.boxes].sort()).toEqual(['a', 'b', 'd']);
    expect([...bright.edges].sort()).toEqual(['0', '1']);

    const svg = renderDiagramSvg(typed);
    expect(svg).toContain('data-dg-node="1"');
    expect(svg).toContain('data-dg-reach-nodes="0,1,3"');
    expect(svg).toContain('data-dg-reach-edges="0,1"');
    expect(svg).toContain('role="button"');
    expect(svg).toContain('tabindex="0"');
    expect(svg).toContain('aria-pressed="false"');
    expect(svg).toContain('class="pharos-dg-ring"');

    // Bridge script wires click & keyboard focus toggling
    const normalized = normalizeVisualReportHtml(
      wrapEditorialHtml(
        `<figure data-pharos-diagram="flow">${JSON.stringify(typed.spec)}</figure>`,
      ),
      'Focus check',
    );
    expect(normalized).toContain('toggleDiagramFocus');
    expect(normalized).toContain('clearAllDiagramFocus');
    expect(normalized).toContain('data-dg-reach-nodes');
  });

  it('counts declarative diagram as the sole visual in lintVisualReportHtml without false positives from JSON text', () => {
    const diagramOnlyHtml = `<!doctype html>
    <html><body>
      <main class="page pharos-editorial">
        <h1>Pipeline stalls before verification</h1>
        <figure data-pharos-diagram="flow">
          ${JSON.stringify({
            nodes: [
              { key: 'a', label: 'Avoid class="card" boxes' },
              { key: 'b', label: 'Use border-radius: 16px? Never' },
            ],
            edges: [{ from: 'a', to: 'b', label: 'Clean' }],
          })}
          <figcaption>FIG. 1 · Pipeline</figcaption>
        </figure>
      </main>
    </body></html>`;

    const lint = lintVisualReportHtml(diagramOnlyHtml, {
      takeaway: 'The pipeline stalls before verification and needs one policy rule.',
    });
    expect(lint.metrics.hasSvg).toBe(true);
    expect(lint.metrics.wordsBeforeVisual).toBeLessThanOrEqual(10);
    expect(lint.warnings).toEqual([]);
  });

  it('handles S1-S4 edge cases: marker collision, 20k DoS guard, quote-aware attrs, and raw-JSON entities', () => {
    // S1: prose mentioning the marker strings does NOT suppress <style data-pharos-diagram-style="1">
    const docAboutKit = wrapEditorialHtml(`
      <p>Compiled style tags use data-pharos-diagram="1" and data-pharos-diagram-style="1" markers.</p>
      <figure data-pharos-diagram="flow">
        <script type="application/json">${JSON.stringify(VALID_SPECS.flow)}</script>
      </figure>
    `);
    const compiledKitDoc = compileReportDiagrams(docAboutKit);
    expect(compiledKitDoc).toContain('<style data-pharos-diagram-style="1">');
    expect(compiledKitDoc).toContain('--dg-bg:#0a0a0a;');

    // S2: 20,000-idea & 20,000-edge payloads fail fast (< 150ms) with bounded error count
    const hugeIdeas = {
      centre: { label: 'Root' },
      ideas: Array.from({ length: 20_000 }, (_, i) => ({
        key: `i${i}`,
        label: `Idea ${i}`,
        ...(i > 0 ? { parent: `i${i - 1}` } : {}),
      })),
    };
    const t0 = Date.now();
    const hugeIdeaRes = parseDiagramSpec('ideas', hugeIdeas);
    expect(Date.now() - t0).toBeLessThan(150);
    expect(hugeIdeaRes.ok).toBe(false);
    if (!hugeIdeaRes.ok) {
      expect(hugeIdeaRes.errors.length).toBeLessThanOrEqual(26);
      expect(hugeIdeaRes.errors[0]).toMatch(/20000 ideas exceeds maximum 30/);
    }

    const hugeEdges = {
      nodes: [{ key: 'a', label: 'A' }],
      edges: Array.from({ length: 20_000 }, () => ({ from: 'a', to: 'a' })),
    };
    const t1 = Date.now();
    const hugeEdgeRes = parseDiagramSpec('flow', hugeEdges);
    expect(Date.now() - t1).toBeLessThan(150);
    expect(hugeEdgeRes.ok).toBe(false);
    if (!hugeEdgeRes.ok) expect(hugeEdgeRes.errors[0]).toMatch(/20000 edges exceeds maximum 120/);

    // S3: quote-aware attribute parsing ignores data-pharos-diagram inside another attr and keeps data-class intact
    const attrHtml = wrapEditorialHtml(`
      <figure title='data-pharos-diagram="flow"'><p>Not a diagram</p></figure>
      <figure data-class="keep" class=bare data-pharos-diagram="flow">
        <script type="application/json">${JSON.stringify(VALID_SPECS.flow)}</script>
      </figure>
    `);
    expect(validateReportDiagrams(attrHtml)).toEqual({ ok: true, count: 1 });
    const compiledAttr = compileReportDiagrams(attrHtml);
    expect(compiledAttr).toContain(
      `<figure title='data-pharos-diagram="flow"'><p>Not a diagram</p></figure>`,
    );
    expect(compiledAttr).toContain('data-class="keep" class="bare pharos-dg"');

    // S4: raw JSON mode decodes safe HTML entities once (no double-escaping R&amp;amp;D)
    const rawEntityHtml = wrapEditorialHtml(`
      <figure data-pharos-diagram="flow">
        {"nodes":[{"key":"a","label":"R&amp;D &lt;team&gt;"}],"edges":[]}
      </figure>
    `);
    expect(validateReportDiagrams(rawEntityHtml)).toEqual({ ok: true, count: 1 });
    const compiledEntity = compileReportDiagrams(rawEntityHtml);
    expect(compiledEntity).toContain('R&amp;D &lt;team&gt;');
    expect(compiledEntity).not.toContain('R&amp;amp;D');
  });

  it('maintains zero box overlaps, in-bounds placement, and zero NaN across dense multi-diagram stress cases', () => {
    const stressCases: TypedDiagramSpec[] = [
      {
        type: 'flow',
        spec: {
          nodes: Array.from({ length: 18 }, (_, i) => ({
            key: `n${i}`,
            label: `Step ${i} with a longer wrapped label to exercise multi-line box sizing cleanly`,
            description: i % 3 === 0 ? 'Supporting detail line under the label' : undefined,
            kind: (['terminal', 'process', 'decision', 'data'] as const)[i % 4],
          })),
          edges: [
            ...Array.from({ length: 17 }, (_, i) => ({
              from: `n${i}`,
              to: `n${i + 1}`,
              label: i % 2 === 0 ? `Handoff ${i}` : undefined,
            })),
            // Back-edges (cycles) + skip-layer edges
            { from: 'n5', to: 'n1', label: 'Retry', style: 'dashed' as const },
            { from: 'n10', to: 'n3', label: 'Fallback' },
            { from: 'n2', to: 'n14', label: 'Fast path' },
          ],
          groups: [
            { key: 'g1', label: 'Intake stage', nodes: ['n1', 'n2', 'n3', 'n4'] },
            { key: 'g2', label: 'Verification stage', nodes: ['n8', 'n9', 'n10', 'n11'] },
          ],
        },
      },
      {
        type: 'sequence',
        spec: {
          actors: Array.from({ length: 6 }, (_, i) => ({ key: `a${i}`, label: `Service ${i}` })),
          steps: Array.from({ length: 14 }, (_, i) => ({
            from: `a${i % 6}`,
            to: `a${(i + (i % 4 === 0 ? 0 : 2)) % 6}`,
            label: `Message step ${i} payload`,
            style: (['call', 'async', 'return'] as const)[i % 3],
            note: i % 5 === 0 ? 'Audit trail recorded' : undefined,
          })),
        },
      },
      {
        type: 'schema',
        spec: {
          tables: Array.from({ length: 8 }, (_, i) => ({
            key: `t${i}`,
            label: `Entity Table ${i}`,
            fields: [
              { name: 'id', type: 'uuid', key: 'primary' as const },
              ...(i > 0
                ? [
                    {
                      name: `t${i - 1}_id`,
                      type: 'uuid',
                      key: 'foreign' as const,
                      references: `t${i - 1}`,
                    },
                  ]
                : []),
              ...(i > 2
                ? [{ name: `root_id`, type: 'uuid', key: 'foreign' as const, references: 't0' }]
                : []),
              { name: 'created_at', type: 'timestamp' },
            ],
          })),
        },
      },
      {
        type: 'ideas',
        spec: {
          centre: { label: 'Portfolio bottlenecks across active workstreams' },
          ideas: [
            { key: 'b1', label: 'Approvals' },
            { key: 'b1a', label: 'Legal sign-off', parent: 'b1' },
            { key: 'b1b', label: 'Budget lock', parent: 'b1' },
            { key: 'b1b1', label: 'Quarterly cap', parent: 'b1b' },
            { key: 'b2', label: 'Verification' },
            { key: 'b2a', label: 'Flaky integration suite', parent: 'b2' },
            { key: 'b2b', label: 'Manual smoke check', parent: 'b2' },
            { key: 'b3', label: 'Data prep' },
            { key: 'b3a', label: 'Missing receipts', parent: 'b3' },
            { key: 'b4', label: 'Scheduling' },
          ],
        },
      },
    ];

    for (const item of stressCases) {
      const scene = layoutDiagram(item);
      assertNoBoxOverlaps(scene.boxes, `stress:${item.type}`);
      for (const box of scene.boxes) {
        expect(Number.isFinite(box.x) && Number.isFinite(box.y)).toBe(true);
        expect(box.x).toBeGreaterThanOrEqual(scene.x);
        expect(box.y).toBeGreaterThanOrEqual(scene.y);
        expect(box.x + box.w).toBeLessThanOrEqual(scene.x + scene.width);
        expect(box.y + box.h).toBeLessThanOrEqual(scene.y + scene.height);
      }
      const svg = renderDiagramSvg(item, { diagramIndex: 0 }, scene);
      expect(svg).not.toContain('NaN');
    }
  });

  it('executes click-to-focus, second-click toggle, Enter/Space, outside-click, and Escape in the bridge script', () => {
    const normalized = normalizeVisualReportHtml(
      wrapEditorialHtml(
        `<figure data-pharos-diagram="flow">${JSON.stringify(VALID_SPECS.flow)}</figure>`,
      ),
      'Bridge runtime check',
    );
    const scriptMatch = /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i.exec(
      normalized,
    );
    expect(scriptMatch).not.toBeNull();
    const bridgeCode = scriptMatch![1]!;

    // Minimal DOM stub sufficient to run the bridge click/keydown listeners directly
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
      if (sel === '[data-dg-node]') return el.hasAttribute('data-dg-node');
      if (sel === '[data-dg-edge]') return el.hasAttribute('data-dg-edge');
      if (sel === '[data-dg-note-edge]') return el.hasAttribute('data-dg-note-edge');
      if (sel === 'svg[data-pharos-dg]')
        return el.tagName === 'SVG' && el.hasAttribute('data-pharos-dg');
      if (sel === 'svg[data-pharos-dg][data-dg-focus]') {
        return (
          el.tagName === 'SVG' &&
          el.hasAttribute('data-pharos-dg') &&
          el.hasAttribute('data-dg-focus')
        );
      }
      return false;
    };

    const mk = (
      tagName: string,
      attrs: Record<string, string> = {},
      parent: FakeEl | null = null,
    ): FakeEl => {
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
    const svg = mk('SVG', { 'data-pharos-dg': '1' }, body);
    const n0 = mk(
      'G',
      {
        'data-dg-node': '0',
        'data-dg-reach-nodes': '0,1',
        'data-dg-reach-edges': '0',
        'aria-pressed': 'false',
      },
      svg,
    );
    const n1 = mk(
      'G',
      {
        'data-dg-node': '1',
        'data-dg-reach-nodes': '0,1',
        'data-dg-reach-edges': '0',
        'aria-pressed': 'false',
      },
      svg,
    );
    const n2 = mk(
      'G',
      {
        'data-dg-node': '2',
        'data-dg-reach-nodes': '2',
        'data-dg-reach-edges': '',
        'aria-pressed': 'false',
      },
      svg,
    );
    const e0 = mk('G', { 'data-dg-edge': '0' }, svg);
    const e1 = mk('G', { 'data-dg-edge': '1' }, svg);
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

    // 1. Click node 0 -> focuses 0+1 and edge 0, dims node 2 and edge 1
    fireClick(n0);
    expect(svg.getAttribute('data-dg-focus')).toBe('0');
    expect(n0.getAttribute('data-dg-selected')).toBe('1');
    expect(n0.getAttribute('aria-pressed')).toBe('true');
    expect(n1.hasAttribute('data-dg-dim')).toBe(false);
    expect(n2.getAttribute('data-dg-dim')).toBe('1');
    expect(e0.getAttribute('data-dg-bright')).toBe('1');
    expect(e1.getAttribute('data-dg-dim')).toBe('1');

    // 2. Click node 0 again -> clears focus
    fireClick(n0);
    expect(svg.hasAttribute('data-dg-focus')).toBe(false);
    expect(n0.getAttribute('aria-pressed')).toBe('false');
    expect(n2.hasAttribute('data-dg-dim')).toBe(false);
    expect(e0.hasAttribute('data-dg-bright')).toBe(false);

    // 3. Enter key focuses node 1; Escape clears focus
    expect(fireKey('Enter', n1)).toBe(true);
    expect(svg.getAttribute('data-dg-focus')).toBe('1');
    expect(n1.getAttribute('aria-pressed')).toBe('true');
    fireKey('Escape', n1);
    expect(svg.hasAttribute('data-dg-focus')).toBe(false);
    expect(n1.getAttribute('aria-pressed')).toBe('false');

    // 4. Space key focuses node 2; outside click clears focus
    expect(fireKey(' ', n2)).toBe(true);
    expect(svg.getAttribute('data-dg-focus')).toBe('2');
    expect(n0.getAttribute('data-dg-dim')).toBe('1');
    fireClick(outside);
    expect(svg.hasAttribute('data-dg-focus')).toBe(false);
    expect(n0.hasAttribute('data-dg-dim')).toBe(false);
  });
});
