import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe('Report Diagram Kit server validation and serve-time compilation', () => {
  it('rejects malformed declarative diagrams in publishDocument with a crisp 400 error and serves compiled SVGs from /reports/:docId', async () => {
    const home = makeTempDir('pharos-diagram-kit-');
    const staticDir = join(home, 'static');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>Pharos</title></head><body>ok</body></html>',
      'utf-8',
    );

    const store = new PharosStore(home);
    const { project } = store.upsertProgress({
      project: { name: 'Diagram Verification', category: 'Product', summary: 'Diagram kit test' },
    });

    // 1. Malformed JSON fails fast with 400
    expect(() =>
      store.publishDocument({
        projectId: project.id,
        topic: 'Reviews',
        title: 'Broken JSON diagram',
        summary: 'Bad spec test',
        takeaway: 'This broken spec should be rejected with a clear 400 error.',
        html: `<!doctype html><html><body><main class="page pharos-editorial"><h1>Bad</h1><figure data-pharos-diagram="flow">{ invalid json }</figure></main></body></html>`,
      }),
    ).toThrow(/Invalid declarative diagram in visual report.*Invalid JSON/);

    // 2. Broken node reference fails fast with 400 and lists known keys
    let thrownStatus: number | undefined;
    let thrownMessage = '';
    try {
      store.publishDocument({
        projectId: project.id,
        topic: 'Reviews',
        title: 'Broken ref diagram',
        summary: 'Bad ref test',
        takeaway: 'This broken reference should be rejected with a clear 400 error.',
        html: `<!doctype html><html><body><main class="page pharos-editorial"><h1>Bad ref</h1><figure data-pharos-diagram="sequence"><script type="application/json">{"actors":[{"key":"a","label":"Agent"}],"steps":[{"from":"a","to":"ghost","label":"Call"}]}</script></figure></main></body></html>`,
      });
    } catch (err) {
      thrownStatus = (err as { statusCode?: number }).statusCode;
      thrownMessage = err instanceof Error ? err.message : String(err);
    }
    expect(thrownStatus).toBe(400);
    expect(thrownMessage).toContain('steps[0].to');
    expect(thrownMessage).toContain('ghost');
    expect(thrownMessage).toContain('its actors: a');

    // 3. Valid zero-CSS report with declarative diagrams publishes cleanly with 0 warnings
    const validHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Zero-CSS Diagram Report</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Requests move cleanly through two validation stages</h1>
  <p class="lead">Declarative diagrams compile at serve time with dark-mode parity and zero custom CSS.</p>
  <div class="kpis">
    <div class="kpi"><div class="val">2</div><div class="lab">Validation stages</div></div>
    <div class="kpi accent"><div class="val">0</div><div class="lab">Warnings</div></div>
  </div>
  <section class="sec" data-section="Pipeline overview">
    <h2><span class="sec-num">1</span>Pipeline overview</h2>
    <figure data-pharos-diagram="flow">
      <script type="application/json">
        {
          "nodes": [
            { "key": "submit", "label": "Publish HTML", "kind": "terminal" },
            { "key": "validate", "label": "Validate spec", "kind": "decision" },
            { "key": "serve", "label": "Compile SVG", "kind": "terminal" }
          ],
          "edges": [
            { "from": "submit", "to": "validate" },
            { "from": "validate", "to": "serve", "label": "Valid" }
          ]
        }
      </script>
      <figcaption>FIG. 1 · Publish-time validation and serve-time compilation</figcaption>
    </figure>
    <div class="honesty"><strong>Scope:</strong> covers server-rendered declarative diagram blocks only.</div>
  </section>
</main>
</body>
</html>`;

    const pub = store.publishDocument({
      projectId: project.id,
      topic: 'Reviews',
      title: 'Diagram Pipeline Check',
      summary: 'End-to-end declarative diagram test',
      takeaway: 'Declarative diagram blocks validate on publish and compile cleanly at serve time.',
      html: validHtml,
    });
    expect(pub.qualityWarnings).toEqual([]);

    // Stored HTML keeps the declarative source intact (not prematurely baked into SQLite)
    const stored = store.getDocumentHtml(pub.document.id).html;
    expect(stored).toContain('data-pharos-diagram="flow"');
    expect(stored).not.toContain('data-pharos-diagram-compiled="1"');

    // 4. GET /reports/:docId serves the compiled inline SVG, Swiss diagram CSS, and bridge focus wiring
    const { server } = createPharosHttpServer({ store, staticDir });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP server address');
      const res = await fetch(`http://127.0.0.1:${addr.port}/reports/${pub.document.id}`);
      expect(res.status).toBe(200);
      const servedHtml = await res.text();

      expect(servedHtml).toContain('data-pharos-editorial="1"');
      expect(servedHtml).toContain('<style data-pharos-diagram-style="1">');
      expect(servedHtml).toContain('data-pharos-diagram-compiled="1"');
      expect(servedHtml).toContain('<svg role="group"');
      expect(servedHtml).toContain('data-dg-type="flow"');
      expect(servedHtml).toContain('data-dg-node="0"');
      expect(servedHtml).toContain('Publish HTML');
      expect(servedHtml).toContain('Compile SVG');
      expect(servedHtml).toContain('FIG. 1 · Publish-time validation and serve-time compilation');
      expect(servedHtml).toContain('toggleDiagramFocus');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});
