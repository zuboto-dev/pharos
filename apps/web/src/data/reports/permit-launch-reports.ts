import { FILE_ICON_SVG, INFO_ICON_SVG, wrapVisualReport } from './report-frame-shell';

export const permitEscrowReportHtml = wrapVisualReport({
  title: 'Escrow & Permit Readiness',
  body: `
    <div class="card">
      <h1>Escrow &amp; Permit Readiness</h1>
      <p class="sub" style="margin-top:4px">82% ($118,400) verified as committed build-out capital; Deposit #3 countersigned escrow PDF and Q4 equipment invoice remain before Dec 21.</p>
    </div>

    <div class="grid g4 sec">
      <div class="kpi">
        <div class="val" style="color:var(--ok)">$118,400</div>
        <div class="lab">Escrow Verified (82%)</div>
        <div class="delta" style="color:var(--ok)">Exceeds $100k baseline</div>
      </div>
      <div class="kpi">
        <div class="val">18 / 22</div>
        <div class="lab">Exhibits Verified</div>
        <div class="delta" style="color:var(--warn)">2 awaiting PDFs</div>
      </div>
      <div class="kpi">
        <div class="val">14d</div>
        <div class="lab">To Packet Lock</div>
        <div class="delta" style="color:var(--mute)">Cutoff Dec 21, 2026</div>
      </div>
      <div class="kpi">
        <div class="val">$26,600</div>
        <div class="lab">Operating Reserve</div>
        <div class="delta" style="color:var(--accent)">Active build-out account</div>
      </div>
    </div>

    <div class="grid g2 sec">
      <div class="card">
        <h3>Escrow Funds Trace</h3>
        <svg viewBox="0 0 520 185" width="100%" aria-label="Escrow funds trace">
          <defs>
            <marker id="ar-c" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0,0 L10,5 L0,10 z" fill="var(--accent)"/>
            </marker>
          </defs>
          <rect x="6" y="20" width="140" height="62" rx="8" fill="var(--card)" stroke="var(--ok)" stroke-width="1.4"/>
          <text x="76" y="45" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--ink)">Capital Reserve</text>
          <text x="76" y="63" text-anchor="middle" font-size="10.5" fill="var(--ok)" font-weight="600">$145,000 · Audited</text>

          <path d="M146 51 H184" stroke="var(--accent)" stroke-width="1.6" fill="none" marker-end="url(#ar-c)"/>

          <rect x="188" y="20" width="142" height="62" rx="8" fill="var(--card)" stroke="var(--accent)" stroke-width="1.4"/>
          <text x="259" y="45" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--ink)">Build-Out Escrow</text>
          <text x="259" y="63" text-anchor="middle" font-size="10.5" fill="var(--accent)" font-weight="600">3 Deposits · 2 Stamped</text>

          <path d="M330 40 C355 40 355 32 376 32" stroke="var(--accent)" stroke-width="1.6" fill="none" marker-end="url(#ar-c)"/>
          <path d="M330 65 C355 65 355 118 376 118" stroke="var(--accent)" stroke-width="1.6" fill="none" marker-end="url(#ar-c)"/>

          <rect x="380" y="8" width="134" height="52" rx="8" fill="var(--ok-soft)" stroke="var(--ok)" stroke-width="1.2"/>
          <text x="447" y="30" text-anchor="middle" font-size="11" font-weight="700" fill="var(--ink)">Committed Spend</text>
          <text x="447" y="47" text-anchor="middle" font-size="10.5" fill="var(--ok)" font-weight="650">$118,400 · 16 Receipts</text>

          <rect x="380" y="92" width="134" height="52" rx="8" fill="var(--warn-soft)" stroke="var(--warn)" stroke-width="1.2"/>
          <text x="447" y="114" text-anchor="middle" font-size="11" font-weight="700" fill="var(--ink)">Working Reserve</text>
          <text x="447" y="131" text-anchor="middle" font-size="10.5" fill="var(--warn)" font-weight="650">$26,600 · Operating</text>

          <rect x="6" y="110" width="356" height="52" rx="8" fill="var(--s2)" stroke="var(--line)"/>
          <text x="18" y="132" font-size="10.5" font-weight="700" fill="var(--ink)">OPEN GAPS BEFORE FILING</text>
          <text x="18" y="149" font-size="10.5" fill="var(--mute)">Deposit #3 Escrow PDF ($32k) · Signed Q4 equipment invoice ($7.4k)</text>
        </svg>
      </div>

      <div class="card">
        <h3>Spend by Category</h3>
        <div class="grid" style="gap:12px;margin-top:4px">
          <div>
            <div class="row" style="justify-content:space-between;font-size:12px"><b>Equipment &amp; Fit-Out</b><span>$44,200 · <span style="color:var(--ok)">Verified</span></span></div>
            <div class="meter" style="margin-top:5px"><i style="width:82%;background:var(--ok)"></i></div>
          </div>
          <div>
            <div class="row" style="justify-content:space-between;font-size:12px"><b>Commercial Studio Lease</b><span>$31,800 · <span style="color:var(--ok)">Verified</span></span></div>
            <div class="meter" style="margin-top:5px"><i style="width:100%;background:var(--ok)"></i></div>
          </div>
          <div>
            <div class="row" style="justify-content:space-between;font-size:12px"><b>Architect &amp; Permit Fees</b><span>$22,400 · <span style="color:var(--ok)">Verified</span></span></div>
            <div class="meter" style="margin-top:5px"><i style="width:100%;background:var(--accent)"></i></div>
          </div>
          <div>
            <div class="row" style="justify-content:space-between;font-size:12px"><b>Fixtures &amp; Safety</b><span>$20,000 · <span style="color:var(--warn)">1 Pending</span></span></div>
            <div class="meter" style="margin-top:5px"><i style="width:65%;background:var(--warn)"></i></div>
          </div>
        </div>
        <div class="row" style="margin-top:16px">
          <button class="src-btn" data-file-id="file_prm_escrow">${FILE_ICON_SVG} Escrow-Ledger-Summary.pdf</button>
          <button class="src-btn" data-file-id="file_prm_lease">${FILE_ICON_SVG} Commercial-Lease-Signed.pdf</button>
        </div>
      </div>
    </div>

    <div class="card sec">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <h3 style="margin:0">Exhibit Verification Matrix</h3>
        <div class="row" id="prm-filters">
          <button class="btn-filter active" data-filter="all">All (6)</button>
          <button class="btn-filter" data-filter="verified">Verified (3)</button>
          <button class="btn-filter" data-filter="pending">Pending (2)</button>
          <button class="btn-filter" data-filter="missing">Missing (1)</button>
        </div>
      </div>
      <table class="table">
        <thead>
          <tr><th>Exhibit</th><th>Document</th><th>Scope</th><th>Status</th><th>Source</th></tr>
        </thead>
        <tbody id="prm-rows"></tbody>
      </table>
    </div>

    <div class="note">
      ${INFO_ICON_SVG}
      <div><b>Scope Note:</b> Municipal review calendar slots shift weekly; permit packet lock requires countersigned Deposit #3 PDF by Dec 18.</div>
    </div>
  `,
  script: `
    const FILE_IC = '${FILE_ICON_SVG}';
    const rows = [
      { ex: 'B-1', name: 'Zoning & Reserve Audit', cat: 'Escrow Proof', amt: '2024–2026', st: 'verified', file: 'file_prm_zoning', fileLabel: 'Zoning-Audit.pdf' },
      { ex: 'B-2', name: 'Deposits #1 & #2 Stamped Receipts', cat: 'Escrow Trace', amt: '$113,000', st: 'verified', file: 'file_prm_escrow', fileLabel: 'Escrow-Ledger-Summary.pdf' },
      { ex: 'C-1', name: '24-Month Studio Lease', cat: 'Site Control', amt: '$31,800', st: 'verified', file: 'file_prm_lease', fileLabel: 'Commercial-Lease-Signed.pdf' },
      { ex: 'B-3', name: 'Deposit #3 Escrow Receipt', cat: 'Escrow Trace', amt: '$32,000', st: 'pending', file: 'file_prm_escrow', fileLabel: 'Escrow-Ledger-Summary.pdf' },
      { ex: 'C-4', name: 'Q4 Equipment Paid Invoice', cat: 'Build-Out Spend', amt: '$7,400', st: 'pending', file: 'file_prm_plan', fileLabel: 'Studio-Buildout-Plan.pdf' },
      { ex: 'D-2', name: 'Structural Engineer Sign-Off', cat: 'Code Compliance', amt: '2,400 sq ft', st: 'missing', file: 'file_prm_plan', fileLabel: 'Studio-Buildout-Plan.pdf' }
    ];
    const badge = (s) => s === 'verified' ? '<span class="tag ok">Verified</span>' : s === 'pending' ? '<span class="tag warn">Pending PDF</span>' : '<span class="tag no">Missing</span>';
    function render(filter) {
      const list = filter === 'all' ? rows : rows.filter(r => r.st === filter);
      document.getElementById('prm-rows').innerHTML = list.map(r => \`
        <tr>
          <td class="mono" style="color:var(--mute)">\${r.ex}</td>
          <td><b>\${r.name}</b><div class="small sub">\${r.cat}</div></td>
          <td class="mono">\${r.amt}</td>
          <td>\${badge(r.st)}</td>
          <td><button class="src-btn" data-file-id="\${r.file}">\${FILE_IC} \${r.fileLabel}</button></td>
        </tr>\`).join('');
      window.pharos.notifyHeight();
    }
    document.getElementById('prm-filters').addEventListener('click', (e) => {
      const b = e.target.closest('[data-filter]');
      if (!b) return;
      document.querySelectorAll('#prm-filters .btn-filter').forEach(el => el.classList.remove('active'));
      b.classList.add('active');
      render(b.dataset.filter);
    });
    render('all');
  `,
});

export const permitScheduleReportHtml = wrapVisualReport({
  title: 'Permit Filing Schedule',
  body: `
    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:8px">
        <span class="tag">Studio Permit &amp; Launch · Filing</span>
        <span class="tag accent">Target Inspection · Late Jan 2027</span>
      </div>
      <h1>Permit Filing Schedule</h1>
      <p class="sub" style="margin-top:4px">14 days to permit packet lock; municipal submission remains on track if Deposit #3 clears by Dec 18.</p>
    </div>

    <div class="card sec">
      <h3>Critical Path</h3>
      <svg viewBox="0 0 760 140" width="100%" aria-label="Permit milestone schedule">
        <line x1="56" y1="62" x2="704" y2="62" stroke="var(--line)" stroke-width="3"/>
        <line x1="56" y1="62" x2="310" y2="62" stroke="var(--ok)" stroke-width="3"/>

        <g>
          <circle cx="56" cy="62" r="10" fill="var(--ok)"/>
          <text x="56" y="92" text-anchor="middle" font-size="11.5" font-weight="650" fill="var(--ink)">Site &amp; Plan</text>
          <text x="56" y="108" text-anchor="middle" font-size="10.5" fill="var(--mute)">Nov 18 · Done</text>
        </g>
        <g>
          <circle cx="218" cy="62" r="10" fill="var(--ok)"/>
          <text x="218" y="92" text-anchor="middle" font-size="11.5" font-weight="650" fill="var(--ink)">Escrow Spend</text>
          <text x="218" y="108" text-anchor="middle" font-size="10.5" fill="var(--mute)">Dec 02 · Done</text>
        </g>
        <g>
          <circle cx="380" cy="62" r="13" fill="var(--card)" stroke="var(--accent)" stroke-width="3"/>
          <circle cx="380" cy="62" r="4.5" fill="var(--accent)"/>
          <rect x="342" y="20" width="76" height="20" rx="4" fill="var(--accent-soft)"/>
          <text x="380" y="33.5" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--accent)">CURRENT</text>
          <text x="380" y="94" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--ink)">Evidence Lock</text>
          <text x="380" y="110" text-anchor="middle" font-size="10.5" fill="var(--accent)" font-weight="600">Dec 21 · 14d</text>
        </g>
        <g>
          <circle cx="542" cy="62" r="10" fill="var(--card)" stroke="var(--line)" stroke-width="2.5"/>
          <text x="542" y="92" text-anchor="middle" font-size="11.5" font-weight="650" fill="var(--ink)">Board Filing</text>
          <text x="542" y="108" text-anchor="middle" font-size="10.5" fill="var(--mute)">Jan 05 Target</text>
        </g>
        <g>
          <circle cx="704" cy="62" r="10" fill="var(--card)" stroke="var(--line)" stroke-width="2.5"/>
          <text x="704" y="92" text-anchor="middle" font-size="11.5" font-weight="650" fill="var(--ink)">Inspection</text>
          <text x="704" y="108" text-anchor="middle" font-size="10.5" fill="var(--mute)">Jan 26 Est.</text>
        </g>
      </svg>
    </div>

    <div class="grid g2 sec">
      <div class="card">
        <h3>Inspection Readiness</h3>
        <div class="grid" style="gap:8px" id="prep-list"></div>
      </div>
      <div class="card">
        <h3>Referenced Exhibits</h3>
        <div class="grid" style="gap:8px">
          <button class="src-btn" data-file-id="file_prm_plan">${FILE_ICON_SVG} Studio-Buildout-Plan.pdf</button>
          <button class="src-btn" data-file-id="file_prm_lease">${FILE_ICON_SVG} Commercial-Lease-Signed.pdf</button>
          <button class="src-btn" data-file-id="file_prm_zoning">${FILE_ICON_SVG} Zoning-Audit.pdf</button>
        </div>
      </div>
    </div>
  `,
  script: `
    const prep = [
      { text: '2-minute floor-plan & occupancy summary', done: true },
      { text: '$118.4k escrow spend walkthrough with exhibit tabs', done: true },
      { text: 'Fire marshal egress & signage walkthrough', done: false },
      { text: 'Signed lease & stamped escrow binder', done: false }
    ];
    function drawPrep() {
      document.getElementById('prep-list').innerHTML = prep.map((p, idx) => \`
        <label style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:6px;border:1px solid var(--line);cursor:pointer;background:\${p.done ? 'var(--ok-soft)' : 'var(--card)'}">
          <input type="checkbox" \${p.done ? 'checked' : ''} data-idx="\${idx}" style="width:15px;height:15px;accent-color:var(--ok)"/>
          <span style="font-size:12.5px;\${p.done ? 'text-decoration:line-through;color:var(--mute)' : 'color:var(--ink)'}">\${p.text}</span>
        </label>\`).join('');
      window.pharos.notifyHeight();
    }
    document.getElementById('prep-list').addEventListener('change', (e) => {
      const idx = Number(e.target.dataset.idx);
      if (!Number.isNaN(idx)) { prep[idx].done = !prep[idx].done; drawPrep(); }
    });
    drawPrep();
  `,
});
