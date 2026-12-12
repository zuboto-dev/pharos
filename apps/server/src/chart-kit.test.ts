import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_TOOL_NAMES } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Report Chart Kit server validation and serve-time compilation', () => {
  it('rejects malformed declarative charts with crisp 400 errors and serves compiled SVGs from /reports/:docId', async () => {
    // Hard Charter invariant: strictly 7 MCP tools
    expect(MCP_TOOL_NAMES).toHaveLength(7);

    const home = makeTempDir('pharos-chart-kit-');
    const staticDir = join(home, 'static');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>Pharos</title></head><body>ok</body></html>',
      'utf-8',
    );

    const store = new PharosStore(home);
    const { project } = store.upsertProgress({
      project: { name: 'Chart Verification', category: 'Product', summary: 'Chart kit test' },
    });

    // 1. Malformed JSON fails fast with 400
    expect(() =>
      store.publishDocument({
        projectId: project.id,
        topic: 'Reviews',
        title: 'Broken JSON chart',
        summary: 'Bad spec test',
        takeaway: 'This broken chart spec should be rejected with a clear 400 error.',
        html: `<!doctype html><html><body><main class="page pharos-editorial"><h1>Bad</h1><figure data-pharos-chart="waterfall">{ invalid json }</figure></main></body></html>`,
      }),
    ).toThrow(/Invalid declarative chart in visual report.*Invalid JSON/);

    // 2. Broken reference / invalid calendar date fails fast with 400
    let thrownStatus: number | undefined;
    let thrownMessage = '';
    try {
      store.publishDocument({
        projectId: project.id,
        topic: 'Reviews',
        title: 'Broken plan chart',
        summary: 'Bad date and ref test',
        takeaway: 'This broken chart reference should be rejected with a clear 400 error.',
        html: `<!doctype html><html><body><main class="page pharos-editorial"><h1>Bad</h1><figure data-pharos-chart="plan-bars"><script type="application/json">{"today":"2026-02-30","items":[{"key":"a","label":"Task A","start":"2026-12-01","end":"2026-12-05","dependsOn":["ghost"]}]}</script></figure></main></body></html>`,
      });
    } catch (err) {
      thrownStatus = (err as { statusCode?: number }).statusCode;
      thrownMessage = err instanceof Error ? err.message : String(err);
    }
    expect(thrownStatus).toBe(400);
    expect(thrownMessage).toContain('2026-02-30');
    expect(thrownMessage).toContain('ghost');
    expect(thrownMessage).toContain('its items: a');

    // 3. Valid zero-CSS report with declarative charts publishes cleanly with 0 warnings
    const validHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Zero-CSS Chart Report</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Net ARR grew while cycle time dropped across all teams</h1>
  <p class="lead">Declarative charts compile at serve time with dark-mode parity and zero custom CSS.</p>
  <div class="kpis">
    <div class="kpi"><div class="val">+$215k</div><div class="lab">Net quarterly change</div></div>
    <div class="kpi accent"><div class="val">0</div><div class="lab">Warnings</div></div>
  </div>
  <section class="sec" data-section="Quarterly revenue bridge">
    <h2><span class="sec-num">1</span>Quarterly revenue bridge</h2>
    <figure data-pharos-chart="waterfall">
      <script type="application/json">
        {
          "unit": "$",
          "start": { "label": "Q1 Base", "value": 1200 },
          "steps": [
            { "label": "New seats", "value": 340 },
            { "label": "Churn", "value": -125 }
          ],
          "totalLabel": "Q2 Ending"
        }
      </script>
      <figcaption>FIG. 1 · Quarterly ARR bridge ($k)</figcaption>
    </figure>
  </section>
  <section class="sec" data-section="Compile latency shift">
    <h2><span class="sec-num">2</span>Compile latency shift</h2>
    <figure data-pharos-chart="dumbbell">
      <script type="application/json">
        {
          "firstLabel": "Before",
          "secondLabel": "After",
          "better": "down",
          "unit": "ms",
          "items": [
            { "label": "Waterfall", "first": 140, "second": 16 },
            { "label": "Sankey", "first": 210, "second": 24 }
          ]
        }
      </script>
      <figcaption>FIG. 2 · Median compile latency</figcaption>
    </figure>
    <div class="honesty"><strong>Scope:</strong> covers server-rendered declarative chart blocks only.</div>
  </section>
</main>
</body>
</html>`;

    const pub = store.publishDocument({
      projectId: project.id,
      topic: 'Reviews',
      title: 'Chart Pipeline Check',
      summary: 'End-to-end declarative chart test',
      takeaway: 'Declarative chart blocks validate on publish and compile cleanly at serve time.',
      html: validHtml,
    });
    expect(pub.qualityWarnings).toEqual([]);

    // Stored HTML keeps the declarative source intact (not prematurely baked into SQLite)
    const stored = store.getDocumentHtml(pub.document.id).html;
    expect(stored).toContain('data-pharos-chart="waterfall"');
    expect(stored).toContain('data-pharos-chart="dumbbell"');
    expect(stored).not.toContain('data-pharos-chart-compiled="1"');

    // 4. GET /reports/:docId serves compiled inline SVGs, Swiss chart CSS, and bridge focus wiring
    const { server } = createPharosHttpServer({ store, staticDir });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP server address');
      const res = await fetch(`http://127.0.0.1:${addr.port}/reports/${pub.document.id}`);
      expect(res.status).toBe(200);
      const servedHtml = await res.text();

      expect(servedHtml).toContain('data-pharos-editorial="1"');
      expect(servedHtml).toContain('<style data-pharos-chart-style="1">');
      expect(servedHtml).toContain('data-pharos-chart-compiled="1"');
      expect(servedHtml).toContain('<svg role="group"');
      expect(servedHtml).toContain('data-ch-type="waterfall"');
      expect(servedHtml).toContain('data-ch-type="dumbbell"');
      expect(servedHtml).toContain('New seats');
      expect(servedHtml).toContain('FIG. 1 · Quarterly ARR bridge ($k)');
      expect(servedHtml).toContain('toggleChartFocus');

      // 5. MCP publish_document rejects invalid declarative chart fast (and preserves exact 7 tools)
      const client = new Client({ name: 'pharos-chart-test', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${addr.port}/mcp`),
      );
      await client.connect(transport);
      try {
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
        expect(tools).toHaveLength(7);

        const badMcpRes = await client.callTool({
          name: 'publish_document',
          arguments: {
            projectId: project.id,
            topic: 'Reviews',
            title: 'MCP bad chart',
            summary: 'Bad MCP chart',
            takeaway: 'Should reject cyclic sankey spec cleanly via MCP.',
            html: `<!doctype html><html><body><main class="page pharos-editorial"><h1>Bad</h1><figure data-pharos-chart="sankey">{"nodes":[{"key":"a","label":"A"},{"key":"b","label":"B"}],"flows":[{"from":"a","to":"b","value":10},{"from":"b","to":"a","value":5}]}</figure></main></body></html>`,
          },
        });
        expect(badMcpRes.isError).toBe(true);
        const errText = (badMcpRes.content as Array<{ text?: string }>)[0]?.text ?? '';
        expect(errText).toMatch(/Invalid declarative chart/i);
        expect(errText).toMatch(/form a cycle/i);
      } finally {
        await client.close();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});
