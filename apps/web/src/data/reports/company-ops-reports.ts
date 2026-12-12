import { FILE_ICON_SVG, wrapVisualReport } from './report-frame-shell';

export const opsRunwayVendorReportHtml = wrapVisualReport({
  title: 'Q4 Runway & Renewals',
  body: `
    <div class="card">
      <h1>Q4 Runway &amp; Renewals</h1>
      <p class="sub" style="margin-top:4px">Runway holds at 14.5 months ($266.8k balance); consolidating dual SaaS renewals by Dec 16 saves $4,860/yr.</p>
    </div>

    <div class="grid g4 sec">
      <div class="kpi"><div class="val" id="ops-runway" style="color:var(--ok)">14.5 mo</div><div class="lab">Projected Runway</div><div class="delta" style="color:var(--ok)">Target floor: 12 mo</div></div>
      <div class="kpi"><div class="val">$18,400</div><div class="lab">Monthly Net Burn</div><div class="delta" style="color:var(--mute)">Down 6% vs Q3</div></div>
      <div class="kpi"><div class="val" style="color:var(--accent)">$4,860</div><div class="lab">Annual Savings</div><div class="delta" style="color:var(--accent)">Unified tier option</div></div>
      <div class="kpi"><div class="val" style="color:var(--warn)">9d</div><div class="lab">Renewal Cutoff</div><div class="delta" style="color:var(--no)">Notice by Dec 16</div></div>
    </div>

    <div class="grid g2 sec">
      <div class="card">
        <h3>Runway Sensitivity</h3>
        <div style="margin:8px 0 12px">
          <div class="row" style="justify-content:space-between;font-size:12.5px;margin-bottom:6px">
            <span>Monthly spend adjustment</span>
            <b class="mono" id="adj-label">+$0 / mo</b>
          </div>
          <input id="adj-slider" type="range" min="-4000" max="8000" step="500" value="0" style="width:100%;accent-color:var(--accent)"/>
          <div class="row" style="justify-content:space-between;font-size:11px;color:var(--faint);margin-top:3px">
            <span>-$4,000</span><span>$0 baseline</span><span>+$8,000</span>
          </div>
        </div>
        <svg viewBox="0 0 460 148" width="100%" id="runway-svg" aria-label="Cash balance projection"></svg>
      </div>

      <div class="card">
        <h3>Renewal Options (Dec 16 Cutoff)</h3>
        <table class="table">
          <thead><tr><th>Option</th><th>Annual</th><th>Effort</th><th>Assessment</th></tr></thead>
          <tbody>
            <tr>
              <td><b>Keep Both Suites</b><div class="small sub">Current overlap</div></td>
              <td class="mono">$11,280</td>
              <td>0h</td>
              <td><span class="tag no">Redundant</span></td>
            </tr>
            <tr style="background:var(--ok-soft)">
              <td><b>Unified Plan</b><div class="small sub">Recommended · 1 seat pool</div></td>
              <td class="mono" style="color:var(--ok);font-weight:700">$6,420</td>
              <td>3h</td>
              <td><span class="tag ok">-$4,860/yr</span></td>
            </tr>
            <tr>
              <td><b>Low-Cost Bundle</b><div class="small sub">Drops audit archive</div></td>
              <td class="mono">$5,100</td>
              <td>14h</td>
              <td><span class="tag warn">High effort</span></td>
            </tr>
          </tbody>
        </table>
        <div class="row" style="margin-top:14px">
          <button class="src-btn" data-file-id="file_ops_ledger">${FILE_ICON_SVG} Q4-Operating-Ledger.xlsx</button>
          <button class="src-btn" data-file-id="file_ops_quote">${FILE_ICON_SVG} Vendor-Renewal-Quotes.pdf</button>
        </div>
      </div>
    </div>
  `,
  script: `
    const cash = 266800;
    const baseBurn = 18400;
    function update(adj) {
      const burn = Math.max(8000, baseBurn + adj);
      const months = cash / burn;
      document.getElementById('adj-label').textContent = (adj >= 0 ? '+' : '-') + '$' + Math.abs(adj).toLocaleString() + ' / mo';
      const el = document.getElementById('ops-runway');
      el.textContent = months.toFixed(1) + ' mo';
      el.style.color = months >= 12 ? 'var(--ok)' : months >= 9 ? 'var(--warn)' : 'var(--no)';

      const pts = [0,2,4,6,8,10,12];
      document.getElementById('runway-svg').innerHTML = pts.map((m, idx) => {
        const rem = Math.max(0, cash - burn * m);
        const h = Math.round((rem / cash) * 94);
        const x = 22 + idx * 62;
        const color = rem / cash > 0.35 ? 'var(--accent)' : 'var(--no)';
        return \`
          <rect x="\${x}" y="\${114 - h}" width="36" height="\${h}" rx="4" fill="\${color}" opacity="\${idx === 0 ? 0.95 : 0.72}"/>
          <text x="\${x + 18}" y="134" text-anchor="middle" font-size="10" fill="var(--mute)">M+\${m}</text>
          <text x="\${x + 18}" y="\${107 - h}" text-anchor="middle" font-size="9.5" font-weight="650" fill="var(--ink)">$\${Math.round(rem/1000)}k</text>\`;
      }).join('');
    }
    document.getElementById('adj-slider').addEventListener('input', (e) => update(Number(e.target.value)));
    update(0);
  `,
});

export const opsComplianceReportHtml = wrapVisualReport({
  title: 'Entity Filings 2026–27',
  body: `
    <div class="card">
      <span class="tag" style="margin-bottom:8px">Company Operations · Compliance</span>
      <h1>Entity Filings 2026–27</h1>
      <p class="sub" style="margin-top:4px">All Q4 filings current; CPA handoff for 1099-NEC and Q1 state report opens January.</p>
    </div>
    <div class="card sec">
      <h3>Filing Schedule</h3>
      <table class="table">
        <thead><tr><th>Filing</th><th>Window</th><th>Owner</th><th>Status</th><th>Source</th></tr></thead>
        <tbody>
          <tr><td><b>Registered Agent</b></td><td>Nov 28, 2026</td><td>Operations</td><td><span class="tag ok">Filed</span></td><td><button class="src-btn" data-file-id="file_ops_comp">${FILE_ICON_SVG} Compliance-Checklist-2026.pdf</button></td></tr>
          <tr><td><b>1099-NEC Forms</b></td><td>Jan 31, 2027</td><td>CPA + Ops</td><td><span class="tag accent">W-9s Ready</span></td><td><button class="src-btn" data-file-id="file_ops_ledger">${FILE_ICON_SVG} Q4-Operating-Ledger.xlsx</button></td></tr>
          <tr><td><b>Annual State Report</b></td><td>Mar 01, 2027</td><td>Operations</td><td><span class="tag">Scheduled</span></td><td><button class="src-btn" data-file-id="file_ops_comp">${FILE_ICON_SVG} Compliance-Checklist-2026.pdf</button></td></tr>
        </tbody>
      </table>
    </div>
  `,
});
