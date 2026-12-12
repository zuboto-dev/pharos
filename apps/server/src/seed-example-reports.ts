/**
 * Two sample reports copied word for word from the reporter skill's examples, so the sample
 * workspace shows what a report can do:
 *  - 01: a brief with exactly two explained terms (dotted underline; a click asks for a plain explanation);
 *  - 05: a fill-in checklist whose answers are saved with the report.
 * The same text is in apps/web/src/data/reports/skill-example-reports.ts; a test checks both against the example files.
 */
export const sampleExplainedTermsReportHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;"
    />
    <title>Capital &amp; Exhibit Readiness Brief</title>
    <style>
      :root {
        --bg: #ffffff;
        --card: #f8f8f6;
        --ink: #111315;
        --mute: #5b6370;
        --faint: #8c95a3;
        --line: #e4e6ea;
        --accent: #1f4e9e;
        --accent-soft: #eef3fb;
        --ok: #1d6f42;
        --ok-soft: #ecf7f0;
        --warn: #9a5b13;
        --warn-soft: #fdf5e6;
        --danger: #b42318;
        --danger-soft: #fef0ef;
      }
      html.dark {
        --bg: #0b0d11;
        --card: #131720;
        --ink: #f2f4f7;
        --mute: #9aa3b2;
        --faint: #677182;
        --line: #232936;
        --accent: #7aa7ff;
        --accent-soft: #16233d;
        --ok: #4ade80;
        --ok-soft: #0f281b;
        --warn: #fbbf24;
        --warn-soft: #2c210b;
        --danger: #f87171;
        --danger-soft: #2f1414;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        padding: 24px;
        background: var(--bg);
        color: var(--ink);
        font:
          13.5px/1.5 -apple-system,
          BlinkMacSystemFont,
          'Inter',
          'Segoe UI',
          sans-serif;
      }
      .tabnum {
        font-variant-numeric: tabular-nums;
      }
      .card {
        background: var(--card);
        border: 1px solid var(--line);
        border-radius: 2px;
        padding: 18px 20px;
      }
      .sec {
        margin-top: 14px;
      }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .tags {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .tag {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 4px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0;
        background: var(--bg);
        border: 1px solid var(--line);
        color: var(--mute);
      }
      .tag.ok {
        background: var(--ok-soft);
        border-color: transparent;
        color: var(--ok);
      }
      .tag.warn {
        background: var(--warn-soft);
        border-color: transparent;
        color: var(--warn);
      }
      .tag.danger {
        background: var(--danger-soft);
        border-color: transparent;
        color: var(--danger);
      }
      .tag.accent {
        background: var(--accent-soft);
        border-color: transparent;
        color: var(--accent);
      }
      h1 {
        margin: 10px 0 4px;
        font-size: 21px;
        letter-spacing: -0.02em;
        line-height: 1.2;
      }
      h2 {
        margin: 0 0 12px;
        font-size: 15px;
        font-weight: 600;
        letter-spacing: 0;
        color: var(--ink);
      }
      .sub {
        margin: 0;
        color: var(--mute);
        font-size: 13px;
      }
      .kpis {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 10px;
        margin-top: 14px;
      }
      .kpi {
        background: var(--card);
        border: 1px solid var(--line);
        border-radius: 2px;
        padding: 14px 16px;
      }
      .kpi .val {
        font-size: 22px;
        font-weight: 700;
        letter-spacing: -0.02em;
      }
      .kpi .lab {
        font-size: 12px;
        letter-spacing: 0;
        color: var(--mute);
        margin-top: 2px;
      }
      .kpi .delta {
        font-size: 11.5px;
        margin-top: 4px;
      }
      .g2 {
        display: grid;
        grid-template-columns: 1.15fr 1fr;
        gap: 14px;
      }
      .filters {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .fbtn {
        border: 1px solid var(--line);
        background: var(--bg);
        color: var(--mute);
        border-radius: 2px;
        padding: 4px 10px;
        font: 600 11.5px/1.2 inherit;
        cursor: pointer;
      }
      .fbtn.active {
        background: var(--ink);
        color: var(--bg);
        border-color: var(--ink);
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12.5px;
      }
      th,
      td {
        text-align: left;
        padding: 9px 10px;
        border-bottom: 1px solid var(--line);
        vertical-align: middle;
      }
      th {
        font-size: 12px;
        letter-spacing: 0;
        color: var(--mute);
      }
      tr.hidden {
        display: none;
      }
      .src-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--line);
        background: var(--bg);
        color: var(--ink);
        border-radius: 2px;
        padding: 5px 10px;
        font: 600 12px/1 inherit;
        cursor: pointer;
      }
      .src-btn:hover {
        border-color: var(--accent);
        color: var(--accent);
      }
      [data-tip] {
        position: relative;
        cursor: help;
        border-bottom: 1px dotted var(--faint);
      }
      [data-tip]:hover::after,
      [data-tip]:focus-visible::after {
        content: attr(data-tip);
        position: absolute;
        left: 50%;
        bottom: calc(100% + 6px);
        transform: translateX(-50%);
        background: var(--ink);
        color: var(--bg);
        font-size: 11.5px;
        line-height: 1.35;
        padding: 6px 10px;
        border-radius: 2px;
        width: max-content;
        max-width: 240px;
        white-space: normal;
        pointer-events: none;
        z-index: 20;
        font-weight: 500;
      }
    </style>
  </head>
  <body>
    <section class="card">
      <div class="row">
        <div class="tags">
          <span class="tag accent">Studio Permit &amp; Launch · Financials</span>
          <span class="tag ok">Confirmed</span>
        </div>
        <span class="sub tabnum">Updated Dec 8, 2026</span>
      </div>
      <h1>Capital &amp; Exhibit Readiness Brief</h1>
      <p class="sub">
        $118,400 (82%) of committed build-out capital is escrow-stamped; one countersigned deposit
        receipt ($32,000) unlocks full Dec 21 permit packet lock.
      </p>
    </section>

    <section class="kpis">
      <div class="kpi">
        <div class="val tabnum">$145,000</div>
        <div class="lab">Committed Capital</div>
        <div class="delta" style="color: var(--mute)">3 transfers settled</div>
      </div>
      <div class="kpi">
        <div class="val tabnum" style="color: var(--ok)">$118,400</div>
        <div class="lab">Bank Verified</div>
        <div class="delta" style="color: var(--ok)">81.7% documentary proof</div>
      </div>
      <div class="kpi">
        <div class="val tabnum" style="color: var(--warn)">$32,000</div>
        <div class="lab">Pending Stamp</div>
        <div class="delta" style="color: var(--warn)">Deposit #3 receipt due Dec 18</div>
      </div>
      <div class="kpi">
        <div class="val tabnum">19 / 22</div>
        <div class="lab">Exhibits Locked</div>
        <div class="delta" style="color: var(--mute)">13d to Dec 21 cutoff</div>
      </div>
    </section>

    <section class="g2 sec">
      <div class="card">
        <h2>Capital Verification Breakdown</h2>
        <svg viewBox="0 0 420 148" width="100%" role="img" aria-label="Capital verification chart">
          <g font-size="11" fill="var(--mute)">
            <text x="0" y="18">Deposit #1 (Escrow)</text>
            <text x="0" y="54">Deposit #2 (Escrow)</text>
            <text x="0" y="90">Lease &amp; Fit-Out</text>
            <text x="0" y="126">Deposit #3 (Receipt Hold)</text>
          </g>
          <g transform="translate(132, 0)">
            <rect x="0" y="6" width="240" height="16" rx="4" fill="var(--line)" opacity="0.55" />
            <rect x="0" y="6" width="176" height="16" rx="4" fill="var(--ok)" />
            <text x="248" y="18" font-size="11" font-weight="700" fill="var(--ink)">$65.0k</text>

            <rect x="0" y="42" width="240" height="16" rx="4" fill="var(--line)" opacity="0.55" />
            <rect x="0" y="42" width="130" height="16" rx="4" fill="var(--ok)" />
            <text x="248" y="54" font-size="11" font-weight="700" fill="var(--ink)">$48.0k</text>

            <rect x="0" y="78" width="240" height="16" rx="4" fill="var(--line)" opacity="0.55" />
            <rect x="0" y="78" width="86" height="16" rx="4" fill="var(--accent)" />
            <text x="248" y="90" font-size="11" font-weight="700" fill="var(--ink)">$31.8k</text>

            <rect x="0" y="114" width="240" height="16" rx="4" fill="var(--line)" opacity="0.55" />
            <rect x="0" y="114" width="86" height="16" rx="4" fill="var(--warn)" />
            <text x="248" y="126" font-size="11" font-weight="700" fill="var(--warn)">$32.0k</text>
          </g>
        </svg>
      </div>

      <div class="card">
        <h2>Readiness Ratio</h2>
        <div class="row" style="justify-content: flex-start; gap: 20px">
          <svg
            viewBox="0 0 120 120"
            width="116"
            height="116"
            role="img"
            aria-label="82 percent verified donut"
          >
            <circle cx="60" cy="60" r="46" fill="none" stroke="var(--line)" stroke-width="12" />
            <circle
              cx="60"
              cy="60"
              r="46"
              fill="none"
              stroke="var(--ok)"
              stroke-width="12"
              stroke-dasharray="236 289"
              stroke-linecap="round"
              transform="rotate(-90 60 60)"
            />
            <text
              x="60"
              y="58"
              text-anchor="middle"
              font-size="20"
              font-weight="700"
              fill="var(--ink)"
            >
              82%
            </text>
            <text x="60" y="74" text-anchor="middle" font-size="10" fill="var(--mute)">
              VERIFIED
            </text>
          </svg>
          <div style="flex: 1; min-width: 160px">
            <p class="sub" style="color: var(--ink); font-weight: 600; margin-bottom: 6px">
              Critical Path Gate
            </p>
            <p class="sub">
              All operating funds have settled. Waiting 3–4 days for the countersigned
              <span
                tabindex="0"
                data-tip="Municipal permit reviewers require countersigned escrow receipts rather than provisional web confirmations."
                data-explain="countersigned escrow receipt"
                >escrow receipt</span
              >
              protects the Dec 21
              <span
                tabindex="0"
                data-tip="Final freeze date when all 22 required exhibits are assembled and submitted together so the city reviewer does not pause the application."
                data-explain="permit filing packet lock"
                >filing binder lock</span
              >.
            </p>
          </div>
        </div>
      </div>
    </section>

    <section class="card sec">
      <div class="row" style="margin-bottom: 10px">
        <h2 style="margin: 0">Exhibit Verification Matrix</h2>
        <div class="filters" role="group" aria-label="Filter exhibits">
          <button type="button" class="fbtn active" data-filter="all">All (4)</button>
          <button type="button" class="fbtn" data-filter="verified">Verified (2)</button>
          <button type="button" class="fbtn" data-filter="pending">Pending (2)</button>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Exhibit</th>
            <th>Evidence</th>
            <th>Amount / Scope</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody id="exhibit-rows">
          <tr data-status="verified">
            <td><b>EX-04 · Escrow Deposit #1</b></td>
            <td>Stamped bank confirmation</td>
            <td class="tabnum">$65,000</td>
            <td><span class="tag ok">Verified</span></td>
          </tr>
          <tr data-status="verified">
            <td><b>EX-05 · Escrow Deposit #2</b></td>
            <td>Stamped bank confirmation</td>
            <td class="tabnum">$48,000</td>
            <td><span class="tag ok">Verified</span></td>
          </tr>
          <tr data-status="pending">
            <td><b>EX-06 · Escrow Deposit #3</b></td>
            <td>Awaiting countersigned escrow PDF</td>
            <td class="tabnum">$32,000</td>
            <td><span class="tag danger">Blocked</span></td>
          </tr>
          <tr data-status="pending">
            <td><b>EX-11 · Structural Sign-Off</b></td>
            <td>Signed architect floor-plan certification</td>
            <td class="tabnum">2,400 sq ft</td>
            <td><span class="tag warn">Due Dec 15</span></td>
          </tr>
        </tbody>
      </table>
      <div class="tags" style="margin-top: 14px">
        <button type="button" class="src-btn" data-file-id="file_prm_escrow">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
          Escrow-Ledger-Summary.pdf
        </button>
      </div>
    </section>

    <script>
      document.querySelectorAll('.fbtn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var filter = btn.getAttribute('data-filter');
          document.querySelectorAll('.fbtn').forEach(function (b) {
            b.classList.remove('active');
          });
          btn.classList.add('active');
          document.querySelectorAll('#exhibit-rows tr').forEach(function (row) {
            var st = row.getAttribute('data-status');
            row.classList.toggle('hidden', filter !== 'all' && st !== filter);
          });
        });
      });
    </script>
  </body>
</html>
`;

export const sampleFillInReportHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;"
    />
    <title>Six documents needed before filing the home renovation permit</title>
    <style>
      :root {
        --ink: #111315;
        --mute: #5b6370;
        --faint: #8e96a3;
        --rule: #e2e4e8;
        --accent: #1f4e9e;
        --accent-soft: #e8eef9;
        --slip: #b4531f;
        --field-bg: #ffffff;
        --field-line: #cfd3da;
      }
      html.dark {
        --ink: #eef0f4;
        --mute: #9aa3b2;
        --faint: #6b7586;
        --rule: #262c38;
        --accent: #7aa7ff;
        --accent-soft: #17233b;
        --slip: #f0a35c;
        --field-bg: #161a22;
        --field-line: #343c4c;
      }
      * {
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
        background: transparent;
        color: var(--ink);
        font:
          16px/1.55 -apple-system,
          BlinkMacSystemFont,
          'Segoe UI',
          Roboto,
          sans-serif;
        -webkit-font-smoothing: antialiased;
        overflow-wrap: anywhere;
      }
      .page {
        max-width: 1080px;
        padding: 8px 4px 40px;
      }
      .num {
        font-variant-numeric: tabular-nums;
      }
      h1 {
        font-size: 40px;
        line-height: 1.14;
        letter-spacing: -0.025em;
        margin: 0;
        max-width: 840px;
      }
      .kpis {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        margin: 26px 0 0;
        border-top: 1px solid var(--rule);
        border-bottom: 1px solid var(--rule);
      }
      .kpi {
        padding: 16px 18px 16px 0;
      }
      .kpi + .kpi {
        padding-left: 18px;
        border-left: 1px solid var(--rule);
      }
      .kpi .v {
        font-size: 34px;
        font-weight: 700;
        letter-spacing: -0.02em;
        line-height: 1.1;
      }
      .kpi .l {
        font-size: 14px;
        color: var(--mute);
        margin-top: 4px;
      }
      .kpi .d {
        font-size: 13px;
        font-weight: 600;
        margin-top: 2px;
        color: var(--mute);
      }
      .kpi .d.accent {
        color: var(--accent);
      }
      section.sec {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 210px;
        column-gap: 40px;
        margin-top: 40px;
        padding-top: 22px;
        border-top: 1px solid var(--rule);
      }
      .sec h2 {
        grid-column: 1;
        font-size: 22px;
        line-height: 1.25;
        letter-spacing: -0.015em;
        margin: 0 0 14px;
      }
      .sec h2 .n {
        color: var(--faint);
        font-weight: 600;
        margin-right: 8px;
      }
      .side {
        grid-column: 2;
        grid-row: 1 / span 3;
        font-size: 13.5px;
        color: var(--mute);
        border-left: 1px solid var(--rule);
        padding-left: 14px;
        align-self: start;
      }
      .side p {
        margin: 0 0 10px;
      }
      .main {
        grid-column: 1;
        min-width: 0;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14.5px;
      }
      th,
      td {
        text-align: left;
        vertical-align: middle;
        padding: 10px 8px;
        border-bottom: 1px solid var(--rule);
      }
      th {
        font-size: 12.5px;
        color: var(--mute);
        font-weight: 600;
      }
      .done-col {
        width: 64px;
        text-align: center;
        white-space: nowrap;
      }
      .item-name {
        font-weight: 600;
        color: var(--ink);
      }
      .item-sub {
        display: block;
        font-size: 13px;
        color: var(--mute);
        margin-top: 2px;
      }
      .field-stack {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      input[type='checkbox'],
      input[type='radio'] {
        width: 16px;
        height: 16px;
        accent-color: var(--accent);
        cursor: pointer;
      }
      input[type='text'],
      input[type='date'],
      select,
      textarea {
        font: inherit;
        font-size: 14px;
        color: var(--ink);
        background: var(--field-bg);
        border: 1px solid var(--field-line);
        border-radius: 2px;
        padding: 6px 9px;
      }
      input[type='text'] {
        width: 100%;
        min-width: 160px;
      }
      input[type='text']:focus,
      input[type='date']:focus,
      select:focus,
      textarea:focus {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
        border-color: var(--accent);
      }
      .pref-grid {
        display: grid;
        gap: 18px;
        max-width: 620px;
      }
      .pref-row {
        display: grid;
        gap: 6px;
      }
      .pref-label {
        font-size: 13.5px;
        font-weight: 600;
        color: var(--mute);
      }
      .radio-group {
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
      }
      .radio-opt {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 14.5px;
        cursor: pointer;
      }
      textarea {
        width: 100%;
        min-height: 76px;
        resize: vertical;
      }
      @media (max-width: 760px) {
        section.sec {
          grid-template-columns: 1fr;
        }
        .side {
          grid-column: 1;
          grid-row: auto;
          margin-top: 12px;
        }
        .kpis {
          grid-template-columns: 1fr;
        }
        .kpi + .kpi {
          padding-left: 0;
          border-left: 0;
          border-top: 1px solid var(--rule);
        }
      }
    </style>
  </head>
  <body>
    <main class="page">
      <h1>Six documents must be confirmed before filing the kitchen renovation permit</h1>

      <div class="kpis">
        <div class="kpi">
          <div class="v num" id="kpi-ready">0 of 6</div>
          <div class="l">Documents ready</div>
          <div class="d accent" id="kpi-remaining">6 remaining</div>
        </div>
        <div class="kpi">
          <div class="v num">10 days</div>
          <div class="l">Typical city review</div>
          <div class="d">Starts when packet is complete</div>
        </div>
        <div class="kpi">
          <div class="v num">$420</div>
          <div class="l">Estimated filing fee</div>
          <div class="d">Paid at submission</div>
        </div>
      </div>

      <section class="sec" data-section="Documents needed">
        <h2><span class="n">01</span>Documents needed for the permit packet</h2>
        <div class="main">
          <table>
            <thead>
              <tr>
                <th class="done-col">Done</th>
                <th>Document</th>
                <th>Details and notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td class="done-col">
                  <input
                    type="checkbox"
                    aria-label="Site plan drawing done"
                    data-field="site_plan_done"
                  />
                </td>
                <td>
                  <span class="item-name">Site plan drawing</span>
                  <span class="item-sub">Scaled floor layout showing removed wall and outlets</span>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label="Site plan drawing note"
                    data-field="site_plan_note"
                    placeholder="Sheet number or architect status"
                  />
                </td>
              </tr>
              <tr>
                <td class="done-col">
                  <input
                    type="checkbox"
                    aria-label="Contractor license copy done"
                    data-field="contractor_license_done"
                  />
                </td>
                <td>
                  <span class="item-name">Contractor license copy</span>
                  <span class="item-sub">Active state license and liability certificate</span>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label="Contractor license note"
                    data-field="contractor_license_note"
                    placeholder="License number or expiry date"
                  />
                </td>
              </tr>
              <tr>
                <td class="done-col">
                  <input
                    type="checkbox"
                    aria-label="Signed owner authorization done"
                    data-field="owner_auth_done"
                  />
                </td>
                <td>
                  <span class="item-name">Signed owner authorization</span>
                  <span class="item-sub">Allows the contractor to submit on your behalf</span>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label="Signed owner authorization note"
                    data-field="owner_auth_note"
                    placeholder="Signed copy status"
                  />
                </td>
              </tr>
              <tr>
                <td class="done-col">
                  <input
                    type="checkbox"
                    aria-label="Structural beam calculation done"
                    data-field="beam_calc_done"
                  />
                </td>
                <td>
                  <span class="item-name">Structural beam calculation</span>
                  <span class="item-sub">Engineer stamp for the new kitchen opening</span>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label="Structural beam calculation note"
                    data-field="beam_calc_note"
                    placeholder="Engineer name or expected return"
                  />
                </td>
              </tr>
              <tr>
                <td class="done-col">
                  <input
                    type="checkbox"
                    aria-label="HOA approval letter done"
                    data-field="hoa_letter_done"
                  />
                </td>
                <td>
                  <span class="item-name">HOA approval letter</span>
                  <span class="item-sub">Written clearance if exterior vent work is included</span>
                </td>
                <td>
                  <div class="field-stack">
                    <select aria-label="HOA review status" data-field="hoa_status">
                      <option value="waiting">Waiting on HOA</option>
                      <option value="approved">Approved</option>
                      <option value="not_required">Not required</option>
                    </select>
                    <input
                      type="text"
                      aria-label="HOA approval note"
                      data-field="hoa_letter_note"
                      placeholder="Board contact or reference"
                    />
                  </div>
                </td>
              </tr>
              <tr>
                <td class="done-col">
                  <input
                    type="checkbox"
                    aria-label="Utility shutoff schedule done"
                    data-field="utility_shutoff_done"
                  />
                </td>
                <td>
                  <span class="item-name">Utility shutoff schedule</span>
                  <span class="item-sub">Planned gas and water disconnect window</span>
                </td>
                <td>
                  <div class="field-stack">
                    <input
                      type="date"
                      aria-label="Utility shutoff date"
                      data-field="utility_shutoff_date"
                    />
                    <input
                      type="text"
                      aria-label="Utility shutoff note"
                      data-field="utility_shutoff_note"
                      placeholder="Plumber or utility confirmation"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <aside class="side">
          <p>
            Every checkbox, note, choice, and date saves automatically. Your agent reads these
            answers before assembling the final packet.
          </p>
        </aside>
      </section>

      <section class="sec" data-section="Filing method and target date">
        <h2><span class="n">02</span>Choose how to file and set the target date</h2>
        <div class="main">
          <div class="pref-grid">
            <div class="pref-row">
              <span class="pref-label">Submission method</span>
              <div class="radio-group" role="radiogroup" aria-label="Submission method">
                <label class="radio-opt">
                  <input type="radio" name="filing_method" data-field="filing_method" value="online" />
                  Online city portal
                </label>
                <label class="radio-opt">
                  <input type="radio" name="filing_method" data-field="filing_method" value="counter" />
                  In-person permit counter
                </label>
                <label class="radio-opt">
                  <input type="radio" name="filing_method" data-field="filing_method" value="expeditor" />
                  Licensed expeditor
                </label>
              </div>
            </div>

            <div class="pref-row">
              <label class="pref-label" for="target-filing-date">Target filing date</label>
              <input id="target-filing-date" type="date" data-field="target_filing_date" />
            </div>

            <div class="pref-row">
              <label class="pref-label" for="filing-notes">Extra notes for the filing packet</label>
              <textarea
                id="filing-notes"
                data-field="filing_notes"
                placeholder="Any timing constraints, contractor details, or questions"
              ></textarea>
            </div>
          </div>
        </div>
        <aside class="side">
          <p>Online filing usually saves two days of counter intake time.</p>
        </aside>
      </section>
    </main>

    <script>
      (function () {
        var boxes = document.querySelectorAll('tbody input[type="checkbox"][data-field]');
        var readyEl = document.getElementById('kpi-ready');
        var remEl = document.getElementById('kpi-remaining');
        function refreshCounts() {
          var done = 0;
          for (var i = 0; i < boxes.length; i++) {
            if (boxes[i].checked) done++;
          }
          var total = boxes.length;
          if (readyEl) readyEl.textContent = done + ' of ' + total;
          if (remEl) {
            var left = total - done;
            remEl.textContent = left === 0 ? 'Ready to file' : left + ' remaining';
          }
        }
        document.addEventListener('change', refreshCounts, true);
        refreshCounts();
      })();
    </script>
  </body>
</html>
`;
