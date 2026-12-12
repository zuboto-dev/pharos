import { FILE_ICON_SVG, wrapVisualReport } from './report-frame-shell';

export const prodBlueprintReportHtml = wrapVisualReport({
  title: 'Architecture Blueprint',
  body: `
    <div class="card">
      <h1>Architecture Blueprint</h1>
      <p class="sub" style="margin-top:4px">4 desktop views, 6 local database tables + local files, 7 agent tools, and bespoke sandboxed HTML/SVG reports.</p>
    </div>

    <div class="grid g4 sec">
      <div class="kpi"><div class="val">4</div><div class="lab">Desktop Views</div><div class="delta" style="color:var(--ok)">Desktop precision</div></div>
      <div class="kpi"><div class="val">6 + 1</div><div class="lab">Tables + Files</div><div class="delta" style="color:var(--mute)">Single local database</div></div>
      <div class="kpi"><div class="val">7</div><div class="lab">Agent Tools Cap</div><div class="delta" style="color:var(--ok)">vs 45+ in v1</div></div>
      <div class="kpi"><div class="val" style="color:var(--ok)">&lt; 12k</div><div class="lab">LOC Ceiling</div><div class="delta" style="color:var(--ok)">vs 470k in v1</div></div>
    </div>

    <div class="card sec">
      <h3>Sprint 1 Milestones</h3>
      <div class="grid g4">
        <div style="padding:12px;border-radius:8px;border:1.5px solid var(--accent);background:var(--accent-soft)">
          <span class="tag accent">M1 · Active</span>
          <b style="display:block;margin:8px 0 4px">Static Prototype</b>
          <span class="small sub">Executive UI, interactive Sensecape roadmap, and bespoke HTML reports.</span>
        </div>
        <div style="padding:12px;border-radius:8px;border:1px solid var(--line)">
          <span class="tag">M2 · Next</span>
          <b style="display:block;margin:8px 0 4px">Local Database &amp; Sandbox</b>
          <span class="small sub">Local DB, CSP HTML serving, local file attachments, live SSE.</span>
        </div>
        <div style="padding:12px;border-radius:8px;border:1px solid var(--line)">
          <span class="tag">M3 · Day 4</span>
          <b style="display:block;margin:8px 0 4px">Agent Tools</b>
          <span class="small sub">7 agent tools and Visual Report Style Guide.</span>
        </div>
        <div style="padding:12px;border-radius:8px;border:1px dashed var(--ok)">
          <span class="tag ok">M4 · Gate</span>
          <b style="display:block;margin:8px 0 4px">Daily-Use Gate</b>
          <span class="small sub">7-day live trial across 5 projects prior to expansion.</span>
        </div>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="src-btn" data-file-id="file_prod_charter">${FILE_ICON_SVG} CHARTER-PRODUCT.md</button>
      </div>
    </div>
  `,
});
