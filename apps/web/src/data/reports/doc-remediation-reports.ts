import { FILE_ICON_SVG, wrapVisualReport } from './report-frame-shell';

export const remediationBatchReportHtml = wrapVisualReport({
  title: 'Batch 03 Audit Map',
  body: `
    <div class="card">
      <h1>Batch 03 Audit Map</h1>
      <p class="sub" style="margin-top:4px">142 of 160 files pass (88.8%); 6 critical table-scope and OCR errors remain ahead of Dec 10 delivery.</p>
    </div>

    <div class="grid g4 sec">
      <div class="kpi"><div class="val" style="color:var(--ok)">88.8%</div><div class="lab">Pass Rate (142 / 160)</div><div class="delta" style="color:var(--ok)">+14.2% this week</div></div>
      <div class="kpi"><div class="val" style="color:var(--no)">6</div><div class="lab">Critical Blockers</div><div class="delta" style="color:var(--no)">Financial tables &amp; OCR</div></div>
      <div class="kpi"><div class="val" style="color:var(--warn)">12</div><div class="lab">Moderate Fixes</div><div class="delta" style="color:var(--warn)">Alt-text &amp; headings</div></div>
      <div class="kpi"><div class="val">3d</div><div class="lab">To Delivery</div><div class="delta" style="color:var(--mute)">Due Dec 10, 2026</div></div>
    </div>

    <div class="card sec">
      <h3>Batch Completion</h3>
      <div class="grid" style="gap:11px">
        <div>
          <div class="row" style="justify-content:space-between;font-size:12px"><b>Batch 01 · Policy Handbooks (45)</b><span style="color:var(--ok);font-weight:650">100% Signed Off</span></div>
          <div class="meter" style="margin-top:5px"><i style="width:100%;background:var(--ok)"></i></div>
        </div>
        <div>
          <div class="row" style="justify-content:space-between;font-size:12px"><b>Batch 02 · Applications (40)</b><span style="color:var(--ok);font-weight:650">100% Signed Off</span></div>
          <div class="meter" style="margin-top:5px"><i style="width:100%;background:var(--ok)"></i></div>
        </div>
        <div>
          <div class="row" style="justify-content:space-between;font-size:12px"><b>Batch 03 · Financial Tables (45)</b><span style="color:var(--accent);font-weight:650">73% · 12 Remaining</span></div>
          <div class="meter" style="margin-top:5px"><i style="width:73%;background:var(--accent)"></i></div>
        </div>
        <div>
          <div class="row" style="justify-content:space-between;font-size:12px"><b>Batch 04 · Legacy Scans (30)</b><span style="color:var(--warn);font-weight:650">80% · 6 Critical</span></div>
          <div class="meter" style="margin-top:5px"><i style="width:80%;background:var(--warn)"></i></div>
        </div>
      </div>
    </div>

    <div class="card sec">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <h3 style="margin:0">Open Exceptions</h3>
        <div class="row" id="rem-filters">
          <button class="btn-filter active" data-sev="all">All (6)</button>
          <button class="btn-filter" data-sev="critical">Critical (3)</button>
          <button class="btn-filter" data-sev="moderate">Moderate (3)</button>
        </div>
      </div>
      <table class="table">
        <thead><tr><th>File</th><th>Exception</th><th>Severity</th><th>Est.</th><th>Audit Source</th></tr></thead>
        <tbody id="rem-rows"></tbody>
      </table>
    </div>
  `,
  script: `
    const FILE_IC = '${FILE_ICON_SVG}';
    const issues = [
      { doc: 'Annual-Budget-FY26.pdf', issue: 'Merged table headers missing scope (pp. 14–19)', sev: 'critical', est: '45m', file: 'file_rem_audit', label: 'Batch03-QA-Log.csv' },
      { doc: 'Scanned-Board-Minutes-2024.pdf', issue: '150 DPI scan requires OCR + reading order', sev: 'critical', est: '60m', file: 'file_rem_scan', label: 'Legacy-Scan-Sample.pdf' },
      { doc: 'Rate-Schedule-Appendix-B.pdf', issue: '3-level nested fee table untagged', sev: 'critical', est: '50m', file: 'file_rem_audit', label: 'Batch03-QA-Log.csv' },
      { doc: 'Benefits-Overview-2026.pdf', issue: '4 charts missing alt descriptions', sev: 'moderate', est: '20m', file: 'file_rem_guide', label: 'WCAG-SignOff-Checklist.pdf' },
      { doc: 'Vendor-Onboarding-Packet.pdf', issue: 'Heading jump H1 to H4 on p. 3', sev: 'moderate', est: '10m', file: 'file_rem_guide', label: 'WCAG-SignOff-Checklist.pdf' },
      { doc: 'Public-Notice-Template.pdf', issue: 'Caption contrast 3.8:1 (requires 4.5:1)', sev: 'moderate', est: '15m', file: 'file_rem_guide', label: 'WCAG-SignOff-Checklist.pdf' }
    ];
    function render(sev) {
      const list = sev === 'all' ? issues : issues.filter(i => i.sev === sev);
      document.getElementById('rem-rows').innerHTML = list.map(i => \`
        <tr>
          <td><b>\${i.doc}</b></td>
          <td class="small sub">\${i.issue}</td>
          <td><span class="tag \${i.sev === 'critical' ? 'no' : 'warn'}">\${i.sev === 'critical' ? 'Critical' : 'Moderate'}</span></td>
          <td class="mono">\${i.est}</td>
          <td><button class="src-btn" data-file-id="\${i.file}">\${FILE_IC} \${i.label}</button></td>
        </tr>\`).join('');
      window.pharos.notifyHeight();
    }
    document.getElementById('rem-filters').addEventListener('click', (e) => {
      const b = e.target.closest('[data-sev]');
      if (!b) return;
      document.querySelectorAll('#rem-filters .btn-filter').forEach(el => el.classList.remove('active'));
      b.classList.add('active');
      render(b.dataset.sev);
    });
    render('all');
  `,
});

export const remediationSignoffReportHtml = wrapVisualReport({
  title: 'Compliance Sign-Off',
  body: `
    <div class="card">
      <span class="tag" style="margin-bottom:8px">Accessibility Audit · Sign-Off</span>
      <h1>Compliance Sign-Off</h1>
      <p class="sub" style="margin-top:4px">5 of 6 compliance gates pass across delivered batches; manual screen-reader audit scheduled Dec 9.</p>
    </div>

    <div class="grid g3 sec">
      <div class="card">
        <h3>PAC Automated Check</h3>
        <div style="font-size:26px;font-weight:700;color:var(--ok)">96.2%</div>
        <p class="sub small" style="margin-top:4px">PDF/UA syntax, fonts embedded, language tags</p>
      </div>
      <div class="card">
        <h3>Reading Order</h3>
        <div style="font-size:26px;font-weight:700;color:var(--accent)">91.0%</div>
        <p class="sub small" style="margin-top:4px">Multi-column sequence verified</p>
      </div>
      <div class="card">
        <h3>Screen-Reader Audit</h3>
        <div style="font-size:26px;font-weight:700;color:var(--warn)">Scheduled</div>
        <p class="sub small" style="margin-top:4px">10% sample spot check · Dec 9</p>
      </div>
    </div>

    <div class="card sec">
      <h3>Verification Records</h3>
      <div class="row">
        <button class="src-btn" data-file-id="file_rem_guide">${FILE_ICON_SVG} WCAG-SignOff-Checklist.pdf</button>
        <button class="src-btn" data-file-id="file_rem_audit">${FILE_ICON_SVG} Batch03-QA-Log.csv</button>
      </div>
    </div>
  `,
});
