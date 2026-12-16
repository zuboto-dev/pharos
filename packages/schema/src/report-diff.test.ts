import { describe, expect, it } from 'vitest';
import {
  computeReportRevisionDiff,
  hashNormalizedBlockText,
  normalizeVisualReportHtml,
  reportStylesDarkMode,
  withPharosFrameStyle,
} from './index.js';

describe('computeReportRevisionDiff', () => {
  it('returns hasChanges: false for identical reports even when scripts/styles/whitespace differ', () => {
    const v1 = `<!doctype html><html><head><style>.a{color:red}</style></head><body>
      <main class="page pharos-editorial">
        <h1>Q1 Architecture Brief</h1>
        <p class="lead">Everything is on schedule.</p>
        <section data-section="Overview">
          <h2>Overview</h2>
          <p>First paragraph with <strong>bold</strong> &amp; entities.</p>
        </section>
      </main>
      <script>console.log("v1")</script>
    </body></html>`;

    const v2 = `<!doctype html><html><head><style>.a{color:blue}</style></head><body>
      <!-- harmless comment -->
      <main class="page pharos-editorial">
        <h1>Q1   Architecture Brief</h1>
        <p class="lead">Everything is on   schedule.</p>
        <section data-section="Overview">
          <h2>Overview</h2>
          <p>First paragraph with <strong>bold</strong> & entities.</p>
        </section>
      </main>
      <script>console.log("v2")</script>
    </body></html>`;

    const diff = computeReportRevisionDiff(v1, v2, {
      fromRevision: 1,
      toRevision: 2,
      previousTitle: 'Q1 Architecture Brief',
      currentTitle: 'Q1 Architecture Brief',
      previousTakeaway: 'On schedule.',
      currentTakeaway: 'On schedule.',
    });

    expect(diff.hasChanges).toBe(false);
    expect(diff.introChanged).toBe(false);
    expect(diff.addedSections).toBe(0);
    expect(diff.modifiedSections).toBe(0);
    expect(diff.sections).toEqual([]);
    expect(diff.removedSections).toEqual([]);
  });

  it('detects added, modified (with exact block fingerprints), removed sections, and intro KPI/lead edits', () => {
    const v1 = `<main class="page pharos-editorial">
      <h1>Launch Readiness</h1>
      <p class="lead">Two blockers remain.</p>
      <div class="kpis">
        <div class="kpi"><div class="val">82%</div><div class="lab">Tests passing</div></div>
        <div class="kpi"><div class="val">2</div><div class="lab">Open blockers</div></div>
      </div>
      <section data-section="Summary">
        <h2>Summary</h2>
        <p>Unchanged intro sentence.</p>
        <p>Old paragraph text.</p>
        <table>
          <tr><td>API Latency</td><td>48ms</td></tr>
          <tr><td>Error Rate</td><td>0.8%</td></tr>
        </table>
      </section>
      <section data-section="Legacy Risks">
        <h2>Legacy Risks</h2>
        <p>Removed section body.</p>
      </section>
    </main>`;

    const v2 = `<main class="page pharos-editorial">
      <h1>Launch Readiness</h1>
      <p class="lead">All blockers cleared for release.</p>
      <div class="kpis">
        <div class="kpi"><div class="val">82%</div><div class="lab">Tests passing</div></div>
        <div class="kpi"><div class="val">0</div><div class="lab">Open blockers</div></div>
      </div>
      <section data-section="Summary">
        <h2>Summary</h2>
        <p>Unchanged intro sentence.</p>
        <p>Updated paragraph text with fresh data.</p>
        <table>
          <tr><td>API Latency</td><td>19ms</td></tr>
          <tr><td>Error Rate</td><td>0.8%</td></tr>
        </table>
      </section>
      <section data-section="Rollout Plan">
        <h2>Rollout Plan</h2>
        <p>Deploy to staging first, then production.</p>
      </section>
    </main>`;

    const diff = computeReportRevisionDiff(v1, v2, {
      fromRevision: 1,
      toRevision: 2,
      previousTakeaway: 'Two blockers remain.',
      currentTakeaway: 'Ready to launch.',
    });

    expect(diff.hasChanges).toBe(true);
    expect(diff.takeawayChanged).toBe(true);
    expect(diff.previousTakeaway).toBe('Two blockers remain.');
    expect(diff.currentTakeaway).toBe('Ready to launch.');

    // Intro detected the lead paragraph AND the changed KPI tile, NOT the unchanged KPI tile
    expect(diff.introChanged).toBe(true);
    expect(diff.introChangedBlockCount).toBe(2);
    expect(diff.introChangedBlockFingerprints).toContain(
      `${hashNormalizedBlockText('All blockers cleared for release.')}#0`,
    );
    expect(diff.introChangedBlockFingerprints).toContain(`${hashNormalizedBlockText('0 Open blockers')}#0`);
    expect(diff.introChangedBlockFingerprints).not.toContain(
      `${hashNormalizedBlockText('82% Tests passing')}#0`,
    );

    // Sections: Summary modified (index 0), Rollout Plan added (index 1), Legacy Risks removed
    expect(diff.modifiedSections).toBe(1);
    expect(diff.addedSections).toBe(1);
    expect(diff.removedSections).toEqual(['Legacy Risks']);
    expect(diff.sections).toHaveLength(2);

    const summary = diff.sections[0]!;
    expect(summary.sectionIndex).toBe(0);
    expect(summary.titleKey).toBe('summary');
    expect(summary.title).toBe('Summary');
    expect(summary.kind).toBe('modified');
    expect(summary.changedBlockCount).toBe(2);
    expect(summary.changedBlockFingerprints).toContain(
      `${hashNormalizedBlockText('Updated paragraph text with fresh data.')}#0`,
    );
    expect(summary.changedBlockFingerprints).toContain(`${hashNormalizedBlockText('API Latency 19ms')}#0`);
    expect(summary.changedBlockFingerprints).not.toContain(
      `${hashNormalizedBlockText('Unchanged intro sentence.')}#0`,
    );
    expect(summary.changedBlockFingerprints).not.toContain(
      `${hashNormalizedBlockText('Error Rate 0.8%')}#0`,
    );

    const rollout = diff.sections[1]!;
    expect(rollout.sectionIndex).toBe(1);
    expect(rollout.title).toBe('Rollout Plan');
    expect(rollout.kind).toBe('added');
    expect(rollout.preview).toContain('Deploy to staging first');
  });

  it('tracks declarative diagram/chart <figure> edits by section-local figure ordinal', () => {
    const v1 = `<main class="page pharos-editorial">
      <section data-section="Architecture">
        <h2>Architecture</h2>
        <figure data-pharos-diagram="flow">
          <script type="application/json">{"nodes":[{"id":"a","label":"Client"},{"id":"b","label":"API"}],"edges":[{"from":"a","to":"b"}]}</script>
          <figcaption>System flow</figcaption>
        </figure>
        <figure data-pharos-chart="bar">
          <script type="application/json">{"items":[{"label":"P50","value":12},{"label":"P99","value":45}]}</script>
          <figcaption>Latency chart</figcaption>
        </figure>
      </section>
    </main>`;

    const v2 = `<main class="page pharos-editorial">
      <section data-section="Architecture">
        <h2>Architecture</h2>
        <figure data-pharos-diagram="flow">
          <script type="application/json">{"nodes":[{"id":"a","label":"Client"},{"id":"b","label":"API"}],"edges":[{"from":"a","to":"b"}]}</script>
          <figcaption>System flow</figcaption>
        </figure>
        <figure data-pharos-chart="bar">
          <script type="application/json">{"items":[{"label":"P50","value":9},{"label":"P99","value":22}]}</script>
          <figcaption>Latency chart</figcaption>
        </figure>
      </section>
    </main>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.sections).toHaveLength(1);
    expect(diff.sections[0]!.changedFigureIndices).toEqual([1]);
    expect(diff.sections[0]!.changedBlockFingerprints).toEqual([]);
  });

  it('supports h2 fallback sections, skips <nav> and hidden blocks, and handles duplicate titles', () => {
    const v1 = `<body>
      <nav><h2>Table of Contents</h2></nav>
      <h2>Findings</h2>
      <p>Alpha one.</p>
      <div hidden><p>Hidden note</p></div>
      <h2>Findings</h2>
      <p>Beta one.</p>
    </body>`;

    const v2 = `<body>
      <nav><h2>Table of Contents</h2></nav>
      <h2>Findings</h2>
      <p>Alpha one.</p>
      <div hidden><p>Changed hidden note</p></div>
      <h2>Findings</h2>
      <p>Beta two updated.</p>
    </body>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.sections).toHaveLength(1);
    expect(diff.sections[0]!.sectionIndex).toBe(1);
    expect(diff.sections[0]!.title).toBe('Findings');
    expect(diff.sections[0]!.kind).toBe('modified');
    expect(diff.sections[0]!.titleKey).toBe('findings#2');
    expect(diff.sections[0]!.changedBlockFingerprints).toEqual([
      `${hashNormalizedBlockText('Beta two updated.')}#0`,
    ]);
  });

  it('detects inter-section and trailing prose outside named containers (P1 #2)', () => {
    const v1 = `<main class="page pharos-editorial">
      <section data-section="Results"><p>Unchanged results.</p></section>
      <p>Inter-section note.</p>
      <section data-section="Appendix"><p>Unchanged appendix.</p></section>
      <p>Deployment is scheduled for Friday.</p>
    </main>`;
    const v2 = `<main class="page pharos-editorial">
      <section data-section="Results"><p>Unchanged results.</p></section>
      <p>Inter-section note updated.</p>
      <section data-section="Appendix"><p>Unchanged appendix.</p></section>
      <p>Deployment is now postponed.</p>
    </main>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.introChanged).toBe(true);
    expect(diff.sections).toEqual([]);
    expect(diff.introChangedBlockFingerprints).toContain(
      `${hashNormalizedBlockText('Inter-section note updated.')}#0`,
    );
    expect(diff.introChangedBlockFingerprints).toContain(
      `${hashNormalizedBlockText('Deployment is now postponed.')}#0`,
    );
  });

  it('tracks nested same-tag data-section containers accurately without overrunning outer boundaries (P2 #3)', () => {
    const v1 = `<main>
      <div data-section="Outer">
        <p>Outer body.</p>
        <div data-section="Inner"><div>Inner detail.</div><p>Inner text.</p></div>
      </div>
      <div data-section="Sibling"><p>Old sibling text.</p></div>
    </main>`;
    const v2 = `<main>
      <div data-section="Outer">
        <p>Outer body.</p>
        <div data-section="Inner"><div>Inner detail.</div><p>Inner text.</p></div>
      </div>
      <div data-section="Sibling"><p>New sibling text.</p></div>
    </main>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    // ONLY Sibling is modified; Outer and Inner are untouched
    expect(diff.sections.map((s) => s.title)).toEqual(['Sibling']);
  });

  it('preserves occurrence specificity via sequence-aware LCS matching (P2 #5)', () => {
    const v1 = `<section data-section="Approvals"><p>Pending.</p><p>Stable.</p><p>Approved.</p></section>`;
    const v2 = `<section data-section="Approvals"><p>Approved.</p><p>Stable.</p><p>Approved.</p></section>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    const fp = hashNormalizedBlockText('Approved.');
    // First paragraph changed (occ #0); unchanged final paragraph (occ #1) stays clean
    expect(diff.sections[0]!.changedBlockFingerprints).toEqual([`${fp}#0`]);

    const v3 = `<section data-section="Approvals"><p>Approved.</p><p>Pending.</p></section>`;
    const v4 = `<section data-section="Approvals"><p>Approved.</p><p>Pending.</p><p>Approved.</p></section>`;
    const diffAppend = computeReportRevisionDiff(v3, v4, { fromRevision: 1, toRevision: 2 });
    expect(diffAppend.sections[0]!.changedBlockFingerprints).toEqual([`${fp}#1`]);

    // Nested <li> items emit in opening-tag document order (parent #0 before child #1)
    const n1 = `<section data-section="Tree"><ul><li>Item<ul><li>Other</li></ul></li></ul></section>`;
    const n2 = `<section data-section="Tree"><ul><li>Item<ul><li>Item</li></ul></li></ul></section>`;
    const diffNested = computeReportRevisionDiff(n1, n2, { fromRevision: 1, toRevision: 2 });
    expect(diffNested.sections[0]!.changedBlockFingerprints).toEqual([
      `${hashNormalizedBlockText('Item')}#1`,
    ]);
  });

  it('ignores closing tags inside <nav> so nested nav divs never prematurely close outer data-section divs (P2 #3)', () => {
    const v1 = `<div data-section="Wrapper">
      <nav><div>Jump link</div></nav>
      <p>Keep A.</p>
      <p>Old B.</p>
    </div>`;
    const v2 = `<div data-section="Wrapper">
      <nav><div>Jump link</div></nav>
      <p>Keep A.</p>
      <p>Updated B.</p>
    </div>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.introChanged).toBe(false);
    expect(diff.sections).toHaveLength(1);
    expect(diff.sections[0]!.title).toBe('Wrapper');
    expect(diff.sections[0]!.changedBlockFingerprints).toEqual([
      `${hashNormalizedBlockText('Updated B.')}#0`,
    ]);
  });

  it('detects board-only JSON updates in pharos-board script blocks', () => {
    const v1 = `<main class="page pharos-editorial">
      <h1>Roadmap Board</h1>
      <script type="application/pharos-board+json">{"title":"Map","nodes":[{"id":"a","label":"Draft"}],"edges":[]}</script>
    </main>`;
    const v2 = `<main class="page pharos-editorial">
      <h1>Roadmap Board</h1>
      <script type="application/pharos-board+json">{"title":"Map","nodes":[{"id":"a","label":"Shipped"}],"edges":[]}</script>
    </main>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.boardChanged).toBe(true);
  });

  it('marks removal-only edits inside a section as modified with removedBlockCount > 0', () => {
    const v1 = `<section data-section="Checklist">
      <h2>Checklist</h2>
      <p>Keep A.</p>
      <p>Delete B.</p>
    </section>`;
    const v2 = `<section data-section="Checklist">
      <h2>Checklist</h2>
      <p>Keep A.</p>
    </section>`;

    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.sections).toHaveLength(1);
    expect(diff.sections[0]!.kind).toBe('modified');
    expect(diff.sections[0]!.changedBlockCount).toBe(0);
    expect(diff.sections[0]!.removedBlockCount).toBe(1);
  });

  it('keeps withPharosFrameStyle idempotent and light-only dark-mode detection invariant', () => {
    const lightOnlyReport = normalizeVisualReportHtml(
      '<html><head><style>body{color:#111;background:#fff}</style></head><body><h1>Light only</h1></body></html>',
      'Light only',
    );
    expect(reportStylesDarkMode(lightOnlyReport)).toBe(false);

    const once = withPharosFrameStyle(lightOnlyReport);
    const twice = withPharosFrameStyle(once);
    expect(twice).toBe(once);
    expect(reportStylesDarkMode(once)).toBe(false);
    expect(once).toContain('data-pharos-light-only="1"');
    expect(once).toContain('--ph-chg-rail');

    const editorialReport = normalizeVisualReportHtml(
      '<main class="page pharos-editorial"><h1>Editorial</h1></main>',
      'Editorial',
    );
    expect(reportStylesDarkMode(editorialReport)).toBe(true);
    const edOnce = withPharosFrameStyle(editorialReport);
    expect(withPharosFrameStyle(edOnce)).toBe(edOnce);
    expect(edOnce).toContain('html.dark{--ph-chg-rail:#6b9bff');
  });

  it('surfaces Impulse walkthrough updates via data-pharos-impulse-hash and poster changes in structural diffs', () => {
    const v1 = `<main class="page pharos-editorial">
      <h1>Launch Plan</h1>
      <section class="sec" data-section="Video Walkthrough" data-pharos-impulse="1" data-pharos-impulse-hash="aaaa1111bbbb2222" data-pharos-poster="/api/files/file_p1/content">
        <h2>Video Walkthrough</h2>
        <div id="imp_wrap"></div>
      </section>
      <section class="sec" data-section="Summary">
        <h2>Summary</h2>
        <p>Unchanged prose paragraph.</p>
      </section>
      <script>const VERSION = 1;</script>
    </main>`;

    // Identical hash & poster with only script body rewritten produces no spurious section diff
    const v1SameHash = v1.replace('const VERSION = 1;', 'const VERSION = 1; // comment');
    const noDiff = computeReportRevisionDiff(v1, v1SameHash, { fromRevision: 1, toRevision: 2 });
    expect(noDiff.hasChanges).toBe(false);

    // Replacing the Impulse bundle updates data-pharos-impulse-hash and marks the section modified
    const v2 = v1
      .replace('aaaa1111bbbb2222', 'cccc3333dddd4444')
      .replace('const VERSION = 1;', 'const VERSION = 2;');
    const diff = computeReportRevisionDiff(v1, v2, { fromRevision: 1, toRevision: 2 });
    expect(diff.hasChanges).toBe(true);
    expect(diff.modifiedSections).toBe(1);
    expect(diff.sections).toHaveLength(1);
    expect(diff.sections[0]!.title).toBe('Video Walkthrough');
    expect(diff.sections[0]!.kind).toBe('modified');
    expect(diff.sections[0]!.changedBlockCount).toBe(1);
    expect(diff.sections[0]!.preview).toBe('Interactive walkthrough updated');

    // Swapping only the desktop poster also flags the walkthrough section as modified
    const v2Poster = v1.replace('/api/files/file_p1/content', '/api/files/file_p2/content');
    const posterDiff = computeReportRevisionDiff(v1, v2Poster, { fromRevision: 1, toRevision: 2 });
    expect(posterDiff.hasChanges).toBe(true);
    expect(posterDiff.sections[0]!.title).toBe('Video Walkthrough');
    expect(posterDiff.sections[0]!.preview).toBe('Interactive walkthrough updated');

    // Adding a brand-new Impulse walkthrough section reports a clean preview
    const noVideo = `<main class="page pharos-editorial"><h1>Launch Plan</h1><section class="sec" data-section="Summary"><h2>Summary</h2><p>Unchanged prose paragraph.</p></section></main>`;
    const addedDiff = computeReportRevisionDiff(noVideo, v1, { fromRevision: 1, toRevision: 2 });
    expect(addedDiff.addedSections).toBe(1);
    expect(addedDiff.sections[0]!.title).toBe('Video Walkthrough');
    expect(addedDiff.sections[0]!.changedBlockCount).toBeGreaterThanOrEqual(1);

    // Mobile-poster-only swap is detected as modified
    const v1Mob = v1.replace(
      'data-pharos-poster="/api/files/file_p1/content"',
      'data-pharos-poster="/api/files/file_p1/content" data-pharos-poster-mobile="/api/files/file_m1/content"',
    );
    const v2Mob = v1Mob.replace('/api/files/file_m1/content', '/api/files/file_m2/content');
    const mobDiff = computeReportRevisionDiff(v1Mob, v2Mob, { fromRevision: 1, toRevision: 2 });
    expect(mobDiff.hasChanges).toBe(true);
    expect(mobDiff.sections[0]!.preview).toBe('Interactive walkthrough updated');

    // Inert <template> Impulse hosts never produce false diffs
    const withTemplateV1 = `${noVideo}<template><section data-section="Ghost" data-pharos-impulse="1" data-pharos-impulse-hash="1111"></section></template>`;
    const withTemplateV2 = `${noVideo}<template><section data-section="Ghost" data-pharos-impulse="1" data-pharos-impulse-hash="2222"></section></template>`;
    expect(
      computeReportRevisionDiff(withTemplateV1, withTemplateV2, { fromRevision: 1, toRevision: 2 }).hasChanges,
    ).toBe(false);

    // Multiple identically titled walkthroughs match by stable data-pharos-impulse-slot so removing the first does NOT misclassify the surviving second as modified
    const twoSlots = `<main class="page pharos-editorial">
      <section class="sec" data-section="Video Walkthrough" data-pharos-impulse="1" data-pharos-impulse-slot="intro" data-pharos-impulse-hash="aaaa1111"><h2>Video Walkthrough</h2></section>
      <section class="sec" data-section="Video Walkthrough" data-pharos-impulse="1" data-pharos-impulse-slot="deep" data-pharos-impulse-hash="bbbb2222"><h2>Video Walkthrough</h2></section>
    </main>`;
    const onlySecondSlot = `<main class="page pharos-editorial">
      <section class="sec" data-section="Video Walkthrough" data-pharos-impulse="1" data-pharos-impulse-slot="deep" data-pharos-impulse-hash="bbbb2222"><h2>Video Walkthrough</h2></section>
    </main>`;
    const slotDiff = computeReportRevisionDiff(twoSlots, onlySecondSlot, { fromRevision: 1, toRevision: 2 });
    expect(slotDiff.removedSections).toEqual(['Video Walkthrough']);
    expect(slotDiff.modifiedSections).toBe(0);
    expect(slotDiff.sections).toHaveLength(0);
  });
});
