import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  MAX_SEARCH_LIMIT,
  MCP_TOOL_NAMES,
  SearchWorkspaceResponseSchema,
  type SearchWorkspaceResponse,
} from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { DocumentTextCache, extractVisibleTextFromHtml } from './search.js';
import { createDemoSeed } from './seed.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pharos-owner-search-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function withTestServer(
  opts: { authToken?: string; seedDemo?: boolean },
  fn: (ctx: { url: string; store: PharosStore; home: string }) => Promise<void>,
) {
  const home = makeTempDir();
  const store = new PharosStore(home);
  if (opts.seedDemo) {
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
  }
  const handle = createPharosHttpServer({
    store,
    ...(opts.authToken ? { authToken: opts.authToken, authScope: 'all' as const } : {}),
  });
  const { url } = await handle.listen(0, '127.0.0.1');
  try {
    await fn({ url, store, home });
  } finally {
    await handle.close();
    store.close();
  }
}

describe('extractVisibleTextFromHtml (O(n) safe visible-text extractor)', () => {
  it('strips head, style, script, nested svg, noscript, comments, and attributes while preserving visible text', () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>HiddenHeadTitle</title>
    <STYLE>.css_secret_selector { color: #ff0000; content: "css_secret_text"; }</STYLE >
    <script>const headSecretJs = "head_js_secret";</script >
  </head>
  <body>
    <!-- html_comment_secret -->
    <main class="page pharos-editorial" data-secret-attr="attr_secret_value">
      <h1>Escrow &amp; Permit Status</h1>
      <style>body { font-family: css_body_secret; }</style>
      <script type="application/pharos-board+json">{"nodes":[{"label":"board_script_secret"}]}</script>
      <svg /><svg viewBox="0 0 100 100"><desc>svg_desc_secret</desc><svg><text>nested_svg_secret</text></svg><text>svg_label_secret</text></svg>
      <noscript>noscript_secret_text</noscript>
      <p title="a > b">Deposit #3 &#x2014; $118.4k verified where x < 5 &amp;lt;tag&amp;gt; &#39;ok&#39;.</p>
    </main>
  </body>
</html>`;

    const extracted = extractVisibleTextFromHtml(html);
    expect(extracted).toContain('Escrow & Permit Status');
    expect(extracted).toContain("Deposit #3 — $118.4k verified where x < 5 &lt;tag&gt; 'ok'.");
    for (const forbidden of [
      'HiddenHeadTitle',
      'css_secret_selector',
      'css_secret_text',
      'css_body_secret',
      'head_js_secret',
      'board_script_secret',
      'svg_desc_secret',
      'nested_svg_secret',
      'svg_label_secret',
      'noscript_secret_text',
      'html_comment_secret',
      'attr_secret_value',
      '<main',
      '</p>',
    ]) {
      expect(extracted).not.toContain(forbidden);
    }
  });

  it('stays linear-time on adversarial unclosed tags, comments, and repeated svg openers', () => {
    const start = Date.now();
    const out1 = extractVisibleTextFromHtml('<a title="'.repeat(20_000));
    const out2 = extractVisibleTextFromHtml('<svg>'.repeat(20_000));
    const out3 = extractVisibleTextFromHtml('<!--'.repeat(20_000));
    const elapsedMs = Date.now() - start;
    expect(out1).toBe('');
    expect(out2).toBe('');
    expect(out3).toBe('');
    expect(elapsedMs).toBeLessThan(500);
  });

  it('caches extracted visible text by (id, updatedAt, htmlBytes) and evicts LRU entries cleanly', () => {
    const cache = new DocumentTextCache(2, 10_000);
    const e1 = cache.set('doc_1', '2026-12-09T00:00:00Z', 20, '<p>Alpha One</p>');
    expect(e1.text).toBe('Alpha One');
    expect(e1.textLower).toBe('alpha one');
    expect(cache.get('doc_1', '2026-12-09T00:00:00Z', 20)).toBe(e1);
    // Stale updatedAt or changed byte length invalidates immediately
    expect(cache.get('doc_1', '2026-12-09T00:00:01Z', 20)).toBeUndefined();
    expect(cache.size).toBe(0);

    cache.set('doc_1', 't1', 10, '<p>One</p>');
    cache.set('doc_2', 't1', 10, '<p>Two</p>');
    // Touch doc_1 so doc_2 becomes least-recently used
    expect(cache.get('doc_1', 't1', 10)?.text).toBe('One');
    cache.set('doc_3', 't1', 10, '<p>Three</p>');
    expect(cache.size).toBe(2);
    expect(cache.get('doc_2', 't1', 10)).toBeUndefined();
    expect(cache.get('doc_1', 't1', 10)?.text).toBe('One');
    expect(cache.get('doc_3', 't1', 10)?.text).toBe('Three');
  });
});

describe('GET /api/search cross-project global full-text search', () => {
  it('searches across all 5 entity kinds, extracts document HTML text safely, and never leaks raw HTML or binary bytes', async () => {
    await withTestServer({}, async ({ url, store }) => {
      const p1 = store.createProject({
        name: 'Harbor Logistics',
        category: 'MaritimeOps',
        summary: 'Port clearance and container tracking',
        goal: 'Zero customs holdback across berth terminals',
        sectionName: 'Active Freight',
      });
      const p2 = store.createProject({
        name: 'Solar Microgrid',
        category: 'Energy',
        summary: 'Battery storage and inverter procurement',
        goal: 'Cut peak grid draw by 40 percent',
      });

      const pub = store.publishDocument({
        projectId: p1.id,
        topic: 'CustomsDossier',
        title: 'Berth Inspection Brief',
        summary: 'Container seal reconciliation summary',
        takeaway: 'All manifest seals matched before gate release',
        html: `<!doctype html><html><head><style>.hidden_css_tok { display: none; }</style></head><body><main class="page pharos-editorial"><h1>Berth Inspection</h1><script>const hidden_js_tok = "nope";</script><svg><text>hidden_svg_tok</text></svg><p>Special crane calibration token: gantry_alpha_99 verified on pier four.</p></main></body></html>`,
      });
      store.addDocumentComment(
        pub.document.id,
        { body: 'Follow-up note: dockmaster_comment_77 signed off.' },
        'owner',
      );

      store.upsertProgress({
        project: { id: p1.id },
        items: [
          {
            id: 'itm_crane_check',
            title: 'Verify quay crane torque',
            kind: 'action',
            status: 'in_progress',
            summary: 'Check gantry bolts before winter storm',
            doneWhen: 'torque_certificate_88 uploaded and signed',
            outcomes: ['calibrated_hoist_44 passed load test'],
            assignee: 'SamiraEngineer',
            reviewers: ['TariqReviewer'],
          },
        ],
        comments: [
          {
            itemId: 'itm_crane_check',
            author: 'SamiraEngineer',
            body: 'handoff_comment_55 ready for inspection',
          },
        ],
      });

      const dec = store.askDecision({
        projectId: p2.id,
        title: 'Inverter Vendor Selection',
        context: 'Choose primary battery inverter supplier for phase two.',
        options: [
          {
            id: 'opt_nord',
            label: 'NordVolt 500kW',
            summary: 'Fastest factory lead time',
            tradeoff: 'Higher harmonic_filter_66 maintenance cost',
            recommended: true,
          },
          {
            id: 'opt_helios',
            label: 'HeliosGrid Pro',
            summary: 'Lower capex per kilowatt',
          },
        ],
      });
      store.addDecisionComment(
        dec.id,
        { body: 'warranty_addendum_33 requested from legal.' },
        'owner',
      );

      // Attach file with binary bytes containing a secret byte marker that must NEVER be searched or leaked
      const binaryPayload = Buffer.from('RAW_BINARY_SECRET_BLOB_999\x00\x01\x02\xff');
      const file = store.attachFile({
        projectId: p2.id,
        name: 'Inverter-Spec-Sheet.pdf',
        topic: 'ProcurementDocs',
        mimeType: 'application/pdf',
        locationType: 'attached',
        location: '/specs/grid/inverter-v4-spec.pdf',
        summary: 'Thermal derating curve and UL1741 certification notes',
        contentBase64: binaryPayload.toString('base64'),
        previewSections: [
          {
            heading: 'Electrical Ratings',
            rows: [{ label: 'Efficiency', value: '98.4% CEC_weighted_22' }],
          },
        ],
      });

      const search = async (qs: string): Promise<SearchWorkspaceResponse> => {
        const res = await fetch(`${url}/api/search?${qs}`);
        expect(res.status, qs).toBe(200);
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        const json = await res.json();
        return SearchWorkspaceResponseSchema.parse(json);
      };

      // 1. Project fields (name, slug, category, goal, sectionName)
      for (const q of ['Harbor Logistics', 'harbor-logistics', 'MaritimeOps', 'berth terminals', 'Active Freight']) {
        const r = await search(`q=${encodeURIComponent(q)}`);
        expect(r.results.some((x) => x.kind === 'project' && x.id === p1.id), q).toBe(true);
      }
      const projHit = (await search('q=Harbor+Logistics')).results.find((x) => x.kind === 'project')!;
      expect(projHit.routeHint).toBe(`/projects/${encodeURIComponent(p1.id)}`);

      // 2. Document fields (title, topic, summary, takeaway, visible HTML body, comments)
      for (const q of [
        'Berth Inspection Brief',
        'CustomsDossier',
        'seal reconciliation',
        'gate release',
        'gantry_alpha_99',
        'dockmaster_comment_77',
      ]) {
        const r = await search(`q=${encodeURIComponent(q)}`);
        const hit = r.results.find((x) => x.kind === 'document' && x.id === pub.document.id);
        expect(hit, q).toBeTruthy();
        expect(hit!.snippet).not.toMatch(/<\/?(?:main|p|h1|style|script|svg)\b/i);
        expect(hit!.routeHint).toBe(`/projects/${encodeURIComponent(p1.id)}/docs/${encodeURIComponent(pub.document.id)}`);
        expect((hit as Record<string, unknown>)['html']).toBeUndefined();
      }
      // Hidden CSS / JS / SVG must NEVER match
      for (const hidden of ['hidden_css_tok', 'hidden_js_tok', 'hidden_svg_tok']) {
        const r = await search(`q=${encodeURIComponent(hidden)}`);
        expect(r.total, hidden).toBe(0);
      }

      // 3. Item fields (title, summary, doneWhen, outcomes, assignee, reviewers, comments)
      for (const q of [
        'quay crane torque',
        'gantry bolts',
        'torque_certificate_88',
        'calibrated_hoist_44',
        'SamiraEngineer',
        'TariqReviewer',
        'handoff_comment_55',
      ]) {
        const r = await search(`q=${encodeURIComponent(q)}`);
        const hit = r.results.find((x) => x.kind === 'item' && x.id === 'itm_crane_check');
        expect(hit, q).toBeTruthy();
        expect(hit!.routeHint).toBe(`/projects/${encodeURIComponent(p1.id)}?task=itm_crane_check`);
      }

      // 4. Decision fields (title, context, options label/summary/tradeoff, comments)
      for (const q of [
        'Inverter Vendor Selection',
        'battery inverter supplier',
        'NordVolt',
        'harmonic_filter_66',
        'warranty_addendum_33',
      ]) {
        const r = await search(`q=${encodeURIComponent(q)}`);
        const hit = r.results.find((x) => x.kind === 'decision' && x.id === dec.id);
        expect(hit, q).toBeTruthy();
        expect(hit!.routeHint).toBe(`/projects/${encodeURIComponent(p2.id)}?decision=${encodeURIComponent(dec.id)}`);
      }

      // 5. File fields (name, folder/topic, summary, location/path, mimeType, previewSections)
      for (const q of [
        'Inverter-Spec-Sheet.pdf',
        'ProcurementDocs',
        'UL1741',
        'inverter-v4-spec.pdf',
        'application/pdf',
        'CEC_weighted_22',
      ]) {
        const r = await search(`q=${encodeURIComponent(q)}`);
        const hit = r.results.find((x) => x.kind === 'file' && x.id === file.id);
        expect(hit, q).toBeTruthy();
        expect(hit!.routeHint).toBe(`/projects/${encodeURIComponent(p2.id)}?find=file:${encodeURIComponent(file.id)}`);
      }
      // Binary file contents on disk must NEVER be searched or leaked
      const binRes = await search('q=RAW_BINARY_SECRET_BLOB_999');
      expect(binRes.total).toBe(0);
    });
  });

  it('ranks exact/title matches above summary and body hits, enforces multi-term AND, and boosts exact phrases', async () => {
    await withTestServer({}, async ({ url, store }) => {
      const p = store.createProject({ name: 'Atlas Platform', summary: 'Core workspace' });

      const docExact = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Zephyr',
        summary: 'Short overview note',
        takeaway: 'Baseline summary',
        html: '<main class="page pharos-editorial"><h1>Overview</h1><p>General text.</p></main>',
      }).document;

      const docTitleWord = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Zephyr Launch Checklist',
        summary: 'Pre-launch milestones',
        takeaway: 'Ready for verification',
        html: '<main class="page pharos-editorial"><h1>Checklist</h1><p>General text.</p></main>',
      }).document;

      const docSummary = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Quarterly Rollout',
        summary: 'Covers the zephyr migration path',
        takeaway: 'Migration scheduled next week',
        html: '<main class="page pharos-editorial"><h1>Rollout</h1><p>General text.</p></main>',
      }).document;

      const docBodyOnly = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Appendix',
        summary: 'Reference appendix',
        takeaway: 'Supporting details',
        html: '<main class="page pharos-editorial"><h1>Appendix</h1><p>Mentions zephyr deep inside body copy.</p></main>',
      }).document;

      const single = (await (
        await fetch(`${url}/api/search?q=zephyr&kinds=document`)
      ).json()) as SearchWorkspaceResponse;
      expect(single.results.map((r) => r.id)).toEqual([
        docExact.id,
        docTitleWord.id,
        docSummary.id,
        docBodyOnly.id,
      ]);
      expect(single.results[0]!.score).toBeGreaterThan(single.results[1]!.score);
      expect(single.results[1]!.score).toBeGreaterThan(single.results[2]!.score);
      expect(single.results[2]!.score).toBeGreaterThan(single.results[3]!.score);

      // Multi-term AND + phrase boost
      const docPhrase = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Weekly Update',
        summary: 'Tracking cobalt relay readiness',
        takeaway: 'Cobalt relay passed bench testing',
        html: '<main class="page pharos-editorial"><h1>Update</h1><p>Details here.</p></main>',
      }).document;

      const docSplit = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Weekly Digest',
        summary: 'Tracking cobalt procurement status',
        takeaway: 'Status green',
        html: '<main class="page pharos-editorial"><h1>Digest</h1><p>Switchgear relay ordered separately.</p></main>',
      }).document;

      store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Unrelated Cobalt Note',
        summary: 'Only cobalt appears here',
        takeaway: 'No second term',
        html: '<main class="page pharos-editorial"><h1>Cobalt</h1><p>Nothing else.</p></main>',
      });

      const multi = (await (
        await fetch(`${url}/api/search?q=${encodeURIComponent('cobalt relay')}&kinds=document`)
      ).json()) as SearchWorkspaceResponse;
      expect(multi.total).toBe(2);
      expect(multi.results.map((r) => r.id)).toEqual([docPhrase.id, docSplit.id]);
      expect(multi.results[0]!.score).toBeGreaterThan(multi.results[1]!.score);

      // Exact entity ID lookup ranks first; meaningful ID prefix matches; noisy short ID fragments do not
      const byExactId = (await (
        await fetch(`${url}/api/search?q=${encodeURIComponent(docBodyOnly.id)}`)
      ).json()) as SearchWorkspaceResponse;
      expect(byExactId.results[0]?.id).toBe(docBodyOnly.id);
      expect(byExactId.results[0]!.score).toBeGreaterThanOrEqual(2000);

      // Edge-punctuation stripping ("zephyr," and "cobalt, relay.") matches cleanly
      const withComma = (await (
        await fetch(`${url}/api/search?q=${encodeURIComponent('zephyr,')}&kinds=document`)
      ).json()) as SearchWorkspaceResponse;
      expect(withComma.results[0]?.id).toBe(docExact.id);

      const multiWithPunct = (await (
        await fetch(`${url}/api/search?q=${encodeURIComponent('"cobalt," relay.')}&kinds=document`)
      ).json()) as SearchWorkspaceResponse;
      expect(multiWithPunct.results.map((r) => r.id)).toEqual([docPhrase.id, docSplit.id]);

      // Unicode length-changing case fold ("İ" -> "i\u0307") keeps snippet centered on the match
      const docTurkish = store.publishDocument({
        projectId: p.id,
        topic: 'Notes',
        title: 'Unicode Offset Check',
        summary: 'Short summary',
        takeaway: 'Short takeaway',
        html: `<main class="page pharos-editorial"><p>${'İ'.repeat(160)} milestone beacon_unicode_hit confirmed at end of report.</p></main>`,
      }).document;
      const uniRes = (await (
        await fetch(`${url}/api/search?q=beacon_unicode_hit&kinds=document`)
      ).json()) as SearchWorkspaceResponse;
      const uniHit = uniRes.results.find((r) => r.id === docTurkish.id);
      expect(uniHit).toBeTruthy();
      expect(uniHit!.snippet).toContain('beacon_unicode_hit');
    });
  });

  it('does not flood results on short/prefix ID fragments and stays fast at 500 reports (60 MB HTML) + 3,000 tasks via text cache', async () => {
    const home = makeTempDir('pharos-search-perf-');
    const store = new PharosStore(home);
    try {
      const p = store.createProject({ name: 'Scale Benchmark', summary: 'Performance workspace' });

      // Bulk-insert 500 ~120 KB HTML reports (~60 MB HTML, mixing CSS, SVG, and prose) and 3,000 tasks
      const db = new DatabaseSync(store.paths.dbPath);
      const cssNoise = `<style>${'.rule_pad { color: #111; margin: 0; }\n'.repeat(600)}</style>`;
      const svgNoise = `<svg viewBox="0 0 100 100">${'<rect x="1" y="1" width="2" height="2"/>'.repeat(800)}</svg>`;
      const proseChunk =
        '<section><h2>Operational Review</h2><p>Facilities completed scheduled safety calibration across harbor terminals and warehouse equipment blocks without unexpected delays.</p></section>';
      const baseHtml = `<!doctype html><html><head>${cssNoise}</head><body><main class="page pharos-editorial">${svgNoise}<h1>Monthly Audit</h1>${proseChunk.repeat(300)}<p>Standard operational review notes across facilities.</p></main></body></html>`;
      expect(Buffer.byteLength(baseHtml, 'utf-8')).toBeGreaterThan(100_000);

      try {
        db.exec('BEGIN IMMEDIATE');
        const insDoc = db.prepare(`
          INSERT INTO documents (id, project_id, folder, title, kind, summary, takeaway, certainty, html, sources_json, warnings_json, comments_json, pinned, updated_at)
          VALUES (?, ?, 'Audits', ?, 'report', 'Routine summary', 'Routine takeaway', 'sourced', ?, '[]', '[]', '[]', 0, ?)
        `);
        const now = '2026-12-09T12:00:00.000Z';
        for (let i = 0; i < 500; i++) {
          const html =
            i === 250
              ? baseHtml.replace('Standard operational review', 'Special gantry crane inspection')
              : baseHtml;
          insDoc.run(`doc_scale_${String(i).padStart(3, '0')}`, p.id, `Audit Report ${i}`, html, now);
        }

        const insItem = db.prepare(`
          INSERT INTO items (id, project_id, title, kind, status, summary, outcomes_json, depends_on_json, related_docs_json, evidence_json, updated_at)
          VALUES (?, ?, ?, 'milestone', 'open', 'Routine checklist item', '[]', '[]', '[]', '[]', ?)
        `);
        for (let i = 0; i < 3000; i++) {
          const title = i === 1234 ? 'Inspect crane hoist' : `Task entry ${i}`;
          insItem.run(`itm_scale_${String(i).padStart(4, '0')}`, p.id, title, now);
        }
        db.exec('COMMIT');
      } finally {
        db.close();
      }

      // Cold search primes the in-memory document text cache
      const tColdStart = performance.now();
      const coldRes = store.searchWorkspace({ q: 'crane' });
      const coldMs = performance.now() - tColdStart;
      expect(coldRes.total).toBe(2);
      expect(coldRes.results.map((r) => r.id).sort()).toEqual(['doc_scale_250', 'itm_scale_1234']);

      // Warm searches avoid re-reading or re-parsing ~60 MB of HTML
      const tHitStart = performance.now();
      const warmHit = store.searchWorkspace({ q: 'crane' });
      const warmHitMs = performance.now() - tHitStart;
      expect(warmHit.total).toBe(2);

      const tMissStart = performance.now();
      const warmMiss = store.searchWorkspace({ q: 'zzznomatchtoken999' });
      const warmMissMs = performance.now() - tMissStart;
      expect(warmMiss.total).toBe(0);

      // Short or bare-prefix ID queries must NOT match 3,000 tasks or 500 docs by ID
      const tIdNoiseStart = performance.now();
      const itmNoise = store.searchWorkspace({ q: 'itm' });
      const itmNoiseMs = performance.now() - tIdNoiseStart;
      expect(itmNoise.total).toBe(0);
      expect(store.searchWorkspace({ q: 'itm_' }).total).toBe(0);
      expect(store.searchWorkspace({ q: 'doc' }).total).toBe(0);
      expect(store.searchWorkspace({ q: 'doc_' }).total).toBe(0);

      // Meaningful ID prefix (>= 4 chars past underscore) still finds matching records
      const prefixHit = store.searchWorkspace({ q: 'itm_scale_1234' });
      expect(prefixHit.results[0]?.id).toBe('itm_scale_1234');
      const prefixShort = store.searchWorkspace({ q: 'doc_scale_25' });
      expect(prefixShort.results.some((r) => r.id === 'doc_scale_250')).toBe(true);

      // Warm queries must stay far faster than cold HTML extraction and sub-second even under parallel test load
      expect(warmHitMs).toBeLessThan(Math.max(coldMs / 3, 250));
      expect(warmMissMs).toBeLessThan(Math.max(coldMs / 3, 250));
      expect(itmNoiseMs).toBeLessThan(Math.max(coldMs / 3, 250));
      expect(warmHitMs).toBeLessThan(1000);
      expect(warmMissMs).toBeLessThan(1000);
      expect(itmNoiseMs).toBeLessThan(1000);

      // Republishing one document invalidates only its cache entry immediately (even with same-length HTML)
      store.publishDocument({
        id: 'doc_scale_250',
        projectId: p.id,
        topic: 'Audits',
        title: 'Audit Report 250',
        summary: 'Routine summary',
        takeaway: 'Routine takeaway',
        html: baseHtml.replace('Standard operational review', 'Updated harbor winch inspection'),
      });
      const afterUpdate = store.searchWorkspace({ q: 'winch', kinds: ['document'] });
      expect(afterUpdate.results.map((r) => r.id)).toEqual(['doc_scale_250']);
      expect(store.searchWorkspace({ q: 'crane', kinds: ['document'] }).total).toBe(0);

      // External/cross-process SQLite update (e.g. stdio MCP) also invalidates via updated_at / octet_length
      const extDb = new DatabaseSync(store.paths.dbPath);
      try {
        extDb
          .prepare('UPDATE documents SET html = ?, updated_at = ? WHERE id = ?')
          .run(
            baseHtml.replace('Standard operational review', 'Crossprocess bollard telemetry check'),
            '2026-12-09T12:05:00.000Z',
            'doc_scale_251',
          );
      } finally {
        extDb.close();
      }
      const afterExtUpdate = store.searchWorkspace({ q: 'bollard', kinds: ['document'] });
      expect(afterExtUpdate.results.map((r) => r.id)).toEqual(['doc_scale_251']);
    } finally {
      store.close();
    }
  });

  it('supports projectId, kinds, includeArchived, limit capping, regex-meta queries, and clean 400/404 validation', async () => {
    await withTestServer({}, async ({ url, store }) => {
      const p1 = store.createProject({ name: 'Alpha Beacon', summary: 'signal_shared project one' });
      const p2 = store.createProject({ name: 'Beta Beacon', summary: 'signal_shared project two' });
      const pArchived = store.createProject({
        name: 'Gamma Archived',
        summary: 'signal_shared archived project',
      });

      const activeDoc = store.publishDocument({
        projectId: p1.id,
        topic: 'General',
        title: 'Active Signal Report',
        summary: 'signal_shared active report',
        takeaway: 'Special tokens: $118.4k C++ foo.*bar (a|b)+[0-9]? path\\end',
        html: '<main class="page pharos-editorial"><h1>Active</h1><p>signal_shared body</p></main>',
      }).document;

      const archivedDoc = store.publishDocument({
        projectId: p1.id,
        topic: 'General',
        title: 'Archived Signal Report',
        summary: 'signal_shared archived report',
        takeaway: 'Old report',
        html: '<main class="page pharos-editorial"><h1>Old</h1><p>signal_shared body</p></main>',
      }).document;
      store.setArchived('document', archivedDoc.id, { archived: true });

      store.upsertProgress({
        project: { id: p1.id },
        items: [
          {
            id: 'itm_active_sig',
            title: 'Active Signal Task',
            kind: 'milestone',
            status: 'open',
            summary: 'signal_shared active task',
          },
          {
            id: 'itm_arch_sig',
            title: 'Archived Signal Task',
            kind: 'milestone',
            status: 'done',
            summary: 'signal_shared archived task',
          },
        ],
      });
      store.setArchived('item', 'itm_arch_sig', { archived: true });

      const archivedProjDoc = store.publishDocument({
        projectId: pArchived.id,
        topic: 'General',
        title: 'Child Of Archived Project',
        summary: 'signal_shared inside archived project',
        takeaway: 'Should hide when project is archived',
        html: '<main class="page pharos-editorial"><h1>Archived Parent</h1><p>signal_shared</p></main>',
      }).document;
      store.updateProject(pArchived.id, { archived: true });

      // Default excludes archived items, archived docs, AND archived projects + their children
      const defaultRes = (await (
        await fetch(`${url}/api/search?q=signal_shared`)
      ).json()) as SearchWorkspaceResponse;
      const defaultIds = defaultRes.results.map((r) => r.id);
      expect(defaultIds).toContain(p1.id);
      expect(defaultIds).toContain(p2.id);
      expect(defaultIds).toContain(activeDoc.id);
      expect(defaultIds).toContain('itm_active_sig');
      expect(defaultIds).not.toContain(archivedDoc.id);
      expect(defaultIds).not.toContain('itm_arch_sig');
      expect(defaultIds).not.toContain(pArchived.id);
      expect(defaultIds).not.toContain(archivedProjDoc.id);
      expect(defaultRes.results.every((r) => r.archived === false)).toBe(true);

      // includeArchived=1 and includeArchived=true surface archived entries with archived: true
      for (const flag of ['1', 'true']) {
        const withArch = (await (
          await fetch(`${url}/api/search?q=signal_shared&includeArchived=${flag}`)
        ).json()) as SearchWorkspaceResponse;
        const archIds = withArch.results.map((r) => r.id);
        expect(archIds, flag).toContain(archivedDoc.id);
        expect(archIds, flag).toContain('itm_arch_sig');
        expect(archIds, flag).toContain(pArchived.id);
        expect(archIds, flag).toContain(archivedProjDoc.id);
        expect(withArch.results.find((r) => r.id === archivedDoc.id)?.archived).toBe(true);
        expect(withArch.results.find((r) => r.id === archivedProjDoc.id)?.archived).toBe(true);
      }

      // projectId filter works by ID and by slug
      const byId = (await (
        await fetch(`${url}/api/search?q=signal_shared&projectId=${encodeURIComponent(p2.id)}`)
      ).json()) as SearchWorkspaceResponse;
      expect(byId.results.map((r) => r.id)).toEqual([p2.id]);

      const bySlug = (await (
        await fetch(`${url}/api/search?q=signal_shared&projectId=${encodeURIComponent(p2.slug)}`)
      ).json()) as SearchWorkspaceResponse;
      expect(bySlug.results.map((r) => r.id)).toEqual([p2.id]);

      // Scoped to archived project: empty when includeArchived=false, populated when true
      const archivedScopeOff = (await (
        await fetch(`${url}/api/search?q=signal_shared&projectId=${encodeURIComponent(pArchived.id)}`)
      ).json()) as SearchWorkspaceResponse;
      expect(archivedScopeOff.total).toBe(0);

      const archivedScopeOn = (await (
        await fetch(
          `${url}/api/search?q=signal_shared&projectId=${encodeURIComponent(pArchived.id)}&includeArchived=true`,
        )
      ).json()) as SearchWorkspaceResponse;
      expect(archivedScopeOn.total).toBe(2);

      // kinds filter (comma-separated and repeated)
      const docsAndItems = (await (
        await fetch(`${url}/api/search?q=signal_shared&kinds=document,item`)
      ).json()) as SearchWorkspaceResponse;
      expect(docsAndItems.results.map((r) => r.kind).sort()).toEqual(['document', 'item']);

      const repeatedKinds = (await (
        await fetch(`${url}/api/search?q=signal_shared&kinds=project&kinds=item`)
      ).json()) as SearchWorkspaceResponse;
      expect(new Set(repeatedKinds.results.map((r) => r.kind))).toEqual(new Set(['project', 'item']));

      // limit caps results while total reflects full match count; oversized limit clamps to MAX_SEARCH_LIMIT
      const limited = (await (
        await fetch(`${url}/api/search?q=signal_shared&limit=2`)
      ).json()) as SearchWorkspaceResponse;
      expect(limited.limit).toBe(2);
      expect(limited.results).toHaveLength(2);
      expect(limited.total).toBe(4);

      const capped = (await (
        await fetch(`${url}/api/search?q=signal_shared&limit=500`)
      ).json()) as SearchWorkspaceResponse;
      expect(capped.limit).toBe(MAX_SEARCH_LIMIT);

      // Special characters & regex metacharacters never throw or misbehave
      for (const tricky of ['$118.4k', 'C++', 'foo.*bar', '(a|b)+[0-9]?', 'path\\end']) {
        const res = await fetch(`${url}/api/search?q=${encodeURIComponent(tricky)}`);
        expect(res.status, tricky).toBe(200);
        const data = (await res.json()) as SearchWorkspaceResponse;
        expect(data.results.some((r) => r.id === activeDoc.id), tricky).toBe(true);
      }

      // Validation errors -> 400 / 404
      expect((await fetch(`${url}/api/search`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=%20%20%20`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=${'a'.repeat(201)}`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&kinds=unknown`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&kinds=,,,`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&includeArchived=maybe`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&limit=0`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&limit=-2`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&limit=abc`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=ok&projectId=prj_missing`)).status).toBe(404);
    });
  });
});

describe('Owner escape hatches, backup cleanup, auth enforcement & zero surface expansion', () => {
  it('enforces PHAROS_AUTH_TOKEN across /api/search, /api/backup, and all owner escape hatches', async () => {
    const token = 'owner-api-secret-token';
    const bearer = { Authorization: `Bearer ${token}` };
    const basic = {
      Authorization: `Basic ${Buffer.from(`owner:${token}`, 'utf8').toString('base64')}`,
    };

    await withTestServer({ authToken: token, seedDemo: true }, async ({ url, store }) => {
      const ws = store.getWorkspace();
      const doc = ws.documents[0]!;
      const item = ws.items[0]!;
      const project = ws.projects[0]!;

      // Unauthenticated requests must all be rejected with 401
      const unauthChecks: Array<[string, RequestInit?]> = [
        [`${url}/api/search?q=permit`],
        [`${url}/api/backup`],
        [
          `${url}/api/projects/${encodeURIComponent(project.id)}`,
          { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'X' }) },
        ],
        [`${url}/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' }],
        [
          `${url}/api/documents/${encodeURIComponent(doc.id)}`,
          { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'X' }) },
        ],
        [`${url}/api/documents/${encodeURIComponent(doc.id)}?confirm=1`, { method: 'DELETE' }],
        [
          `${url}/api/items/${encodeURIComponent(item.id)}`,
          { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'X' }) },
        ],
        [`${url}/api/items/${encodeURIComponent(item.id)}?confirm=1`, { method: 'DELETE' }],
        [
          `${url}/api/documents/${encodeURIComponent(doc.id)}/archive`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: true }) },
        ],
        [
          `${url}/api/items/${encodeURIComponent(item.id)}/archive`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: true }) },
        ],
        [
          `${url}/api/projects/${encodeURIComponent(doc.projectId)}/topics/rename`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: doc.folder, to: 'Renamed' }),
          },
        ],
      ];

      for (const [endpoint, init] of unauthChecks) {
        const res = await fetch(endpoint, init);
        expect(res.status, `${init?.method ?? 'GET'} ${endpoint}`).toBe(401);
      }

      // Authenticated search succeeds with both Bearer and Basic
      const bearerSearch = await fetch(`${url}/api/search?q=permit`, { headers: bearer });
      expect(bearerSearch.status).toBe(200);
      expect(((await bearerSearch.json()) as SearchWorkspaceResponse).total).toBeGreaterThan(0);

      const basicSearch = await fetch(`${url}/api/search?q=permit`, { headers: basic });
      expect(basicSearch.status).toBe(200);

      // Authenticated owner escape hatches: rename, archive/unarchive, topic rename, 428 confirm guard, delete
      const renameDoc = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}`, {
        method: 'PATCH',
        headers: { ...bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Authed Renamed Report' }),
      });
      expect(renameDoc.status).toBe(200);

      const archItem = await fetch(`${url}/api/items/${encodeURIComponent(item.id)}/archive`, {
        method: 'POST',
        headers: { ...bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: true }),
      });
      expect(archItem.status).toBe(200);

      const unarchItem = await fetch(`${url}/api/items/${encodeURIComponent(item.id)}/archive`, {
        method: 'POST',
        headers: { ...bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: false }),
      });
      expect(unarchItem.status).toBe(200);

      const renameTopic = await fetch(
        `${url}/api/projects/${encodeURIComponent(doc.projectId)}/topics/rename`,
        {
          method: 'POST',
          headers: { ...bearer, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: doc.folder, to: 'Owner Renamed Topic' }),
        },
      );
      expect(renameTopic.status).toBe(200);

      // Delete guard (428 without confirm=1) then confirmed delete (200)
      const unconfirmedDel = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}`, {
        method: 'DELETE',
        headers: bearer,
      });
      expect(unconfirmedDel.status).toBe(428);

      const confirmedDel = await fetch(
        `${url}/api/documents/${encodeURIComponent(doc.id)}?confirm=1`,
        { method: 'DELETE', headers: bearer },
      );
      expect(confirmedDel.status).toBe(200);

      // Project rename & delete (with subproject detachment)
      const createdParent = store.createProject({ name: 'Temp Parent', summary: 'Delete test' });
      const createdChild = store.createProject({
        name: 'Temp Child',
        summary: 'Stays alive',
        parentProjectId: createdParent.id,
      });
      const patchProj = await fetch(`${url}/api/projects/${encodeURIComponent(createdParent.id)}`, {
        method: 'PATCH',
        headers: { ...bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Temp Parent Renamed' }),
      });
      expect(patchProj.status).toBe(200);
      const delProj = await fetch(`${url}/api/projects/${encodeURIComponent(createdParent.id)}`, {
        method: 'DELETE',
        headers: bearer,
      });
      expect(delProj.status).toBe(200);
      expect(await delProj.json()).toEqual({
        deletedProjectId: createdParent.id,
        detachedSubprojectIds: [createdChild.id],
      });

      // Authenticated backup streams a valid SQLite copy and cleans up its temp directory
      const beforeTmpBackups = new Set(
        readdirSync(tmpdir()).filter((entry) => entry.startsWith('pharos-backup-')),
      );
      const backupRes = await fetch(`${url}/api/backup`, { headers: basic });
      expect(backupRes.status).toBe(200);
      expect(backupRes.headers.get('content-type')).toBe('application/vnd.sqlite3');
      expect(backupRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(backupRes.headers.get('cache-control')).toBe('no-store');
      expect(backupRes.headers.get('content-disposition')).toMatch(
        /^attachment; filename="pharos-backup-\d{4}-\d{2}-\d{2}-\d{4}\.db"$/,
      );
      const bytes = Buffer.from(await backupRes.arrayBuffer());
      expect(bytes.subarray(0, 16).toString('latin1')).toBe('SQLite format 3\u0000');

      const copyPath = join(makeTempDir('pharos-verify-copy-'), 'downloaded.db');
      writeFileSync(copyPath, bytes);
      const copyDb = new DatabaseSync(copyPath, { readOnly: true });
      try {
        const integrity = copyDb.prepare('PRAGMA integrity_check').get() as {
          integrity_check: string;
        };
        expect(integrity.integrity_check).toBe('ok');
      } finally {
        copyDb.close();
      }

      // Wait briefly for stream close cleanup and assert no new pharos-backup-* temp dir leaked
      await new Promise((r) => setTimeout(r, 50));
      const leakedDirs = readdirSync(tmpdir()).filter(
        (entry) => entry.startsWith('pharos-backup-') && !beforeTmpBackups.has(entry),
      );
      expect(leakedDirs).toEqual([]);
    });
  });

  it('keeps strictly 8 MCP tools and only documented SQLite tables', async () => {
    await withTestServer({ seedDemo: true }, async ({ url, store }) => {
      expect(MCP_TOOL_NAMES).toHaveLength(8);

      const client = new Client({ name: 'surface-check-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`));
      await client.connect(transport);
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(8);
        expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
      } finally {
        await client.close();
      }

      const db = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        const tables = (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all() as Array<{ name: string }>
        ).map((t) => t.name);
        expect(tables).toEqual([
          'decisions',
          'document_field_values',
          'document_revisions',
          'documents',
          'files',
          'item_comments',
          'items',
          'passkeys',
          'projects',
          'provenance_nonces',
          'requests',
          'revoked_sessions',
          'stages',
          'tidy_suggestions',
          'workspace_settings',
        ]);
      } finally {
        db.close();
      }
    });
  });
});
