import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DocumentKindSchema,
  MCP_TOOL_NAMES,
  PublishDocumentInputSchema,
  lintVisualReportHtml,
  validateVisualReportHtml,
} from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createDemoSeed } from './seed.js';

/**
 * Boards made by agents travel inside an ordinary report: publish_document with kind "board" and
 * a `pharos-board` data block in the HTML. Still 7 tools; the block passes the checks untouched.
 */

const BLOCK = `<script type="application/pharos-board+json">${JSON.stringify({
  title: 'Path to a public release',
  nodes: [
    { id: 'a', ref: 'task:itm_ship_privacy_scrub' },
    { id: 'g', label: 'Public repository goes live', kind: 'goal' },
  ],
  edges: [{ from: 'a', to: 'g', label: 'must finish first' }],
})}</script>`;

const page = (extra: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Path to a public release</title>
<style>:root{--ink:#111}html.dark{--ink:#eee}</style></head>
<body class="pharos-editorial"><main class="page">
<h1>One task stands between us and a public release</h1>
<div class="kpis"><div class="kpi"><span class="val">1</span><span class="lab">task left</span></div></div>
<section class="sec" data-section="The path"><svg viewBox="0 0 120 20" role="img" aria-label="One step to release"><rect x="0" y="0" width="60" height="20"></rect></svg></section>
${extra}
</main></body></html>`;

const TAKEAWAY = 'Scrubbing the personal name from the web tests is the one task left before the public release.';

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

describe('Board reports', () => {
  it('"board" is a report kind, and the tool list is still the same 7', () => {
    expect(DocumentKindSchema.options).toContain('board');
    expect(MCP_TOOL_NAMES).toHaveLength(7);
    // Existing inputs stay valid; a board input is valid
    const base = { projectId: 'p', topic: 'Boards', title: 't', summary: 's', takeaway: TAKEAWAY, html: page('') };
    expect(PublishDocumentInputSchema.safeParse(base).success).toBe(true);
    expect(PublishDocumentInputSchema.safeParse({ ...base, kind: 'report' }).success).toBe(true);
    expect(PublishDocumentInputSchema.safeParse({ ...base, kind: 'board' }).success).toBe(true);
  });

  it('the checks do not flag the data block: same result with it as without it', () => {
    expect(validateVisualReportHtml(page(BLOCK))).toEqual({ ok: true });
    const withBlock = lintVisualReportHtml(page(BLOCK), { takeaway: TAKEAWAY });
    const without = lintVisualReportHtml(page(''), { takeaway: TAKEAWAY });
    expect(withBlock.warnings).toEqual(without.warnings);
    expect(withBlock.metrics).toEqual(without.metrics);
  });

  it('the store\'s publish path accepts a board report, keeps its kind and its block, and lists it in the workspace', () => {
    const home = mkdtempSync(join(tmpdir(), 'pharos-board-'));
    homes.push(home);
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const project = store.getWorkspace().projects.find((p) => p.id === 'prj_prod')!;
    const res = store.publishDocument({
      projectId: project.id,
      topic: 'Boards',
      title: 'Path to a public release',
      kind: 'board',
      summary: 'What stands between us and a public release.',
      takeaway: TAKEAWAY,
      html: page(BLOCK),
    });
    expect(res.document.kind).toBe('board');
    expect(res.qualityWarnings.filter((w) => /script|board|json/i.test(w))).toEqual([]);
    const saved = store.getWorkspace().documents.find((d) => d.id === res.document.id)!;
    expect(saved.kind).toBe('board');
    expect(saved.html).toContain('<script type="application/pharos-board+json">');
    expect(saved.html).toContain('"ref":"task:itm_ship_privacy_scrub"');
    store.close();
  });
});
