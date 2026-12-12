/**
 * A made-up fill-in checklist report for pick tests and screenshots. It copies the structure of a
 * real checklist report (a stat strip, a row of file chips, a filter bar of labelled button groups,
 * sections of checkbox rows) with invented words.
 */
export const pickChecklistSampleHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bakery Lease Renewal Checklist</title>
<style>
:root {
  --ink: #16181d;
  --mute: #5d6675;
  --faint: #8e96a4;
  --rule: #e6e9ef;
  --rule-soft: #eef0f5;
  --head: #1c2a3a;
  --accent: #1f4e9e;
  --accent-soft: #edf3fc;
  --card: #ffffff;
  --tint: #f6f8fb;
  --codebg: #f1f3f7;
  --act: #b4690e;
  --mac: #1f6f4a;
  --mac-soft: #ebf7f0;
  --law: #6e3f87;
  --field-bg: #ffffff;
  --field-line: #d4dae3;
}
html.dark {
  --ink: #edf0f6;
  --mute: #9aa4b5;
  --faint: #6c7587;
  --rule: #28303e;
  --rule-soft: #212835;
  --head: #d7e2f0;
  --accent: #7da9ff;
  --accent-soft: #17243b;
  --card: #181d27;
  --tint: #1e2431;
  --codebg: #222938;
  --act: #f0b35a;
  --mac: #7dd3a6;
  --mac-soft: #142c24;
  --law: #cfa4e6;
  --field-bg: #131822;
  --field-line: #343e52;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  background: transparent;
  color: var(--ink);
  font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard", "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
  overflow-wrap: anywhere;
}
.page { max-width: 900px; padding: 8px 4px 56px; }
.num { font-variant-numeric: tabular-nums; }
h1 { font-size: 26px; font-weight: 700; line-height: 1.25; letter-spacing: -0.02em; margin: 0 0 6px; color: var(--ink); }
.lead { color: var(--mute); font-size: 14.5px; margin: 0 0 18px; max-width: 680px; }
code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; color: var(--mute); background: var(--codebg); border-radius: 4px; padding: 1px 5px; }
.kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-top: 1px solid var(--rule); border-bottom: 1px solid var(--rule); margin: 14px 0 18px; }
.kpi { padding: 13px 14px 13px 0; }
.kpi + .kpi { padding-left: 14px; border-left: 1px solid var(--rule); }
.kpi .v { font-size: 24px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.15; color: var(--ink); }
.kpi .l { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--mute); margin-top: 5px; }
.kpi.k-act .v { color: var(--act); }
.kpi.k-law .v { color: var(--law); }
.kpi.k-hold .v { color: var(--faint); }
.kpi.k-acc .v { color: var(--accent); }
.sources { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; margin: 0 0 16px; }
.src-label { font-size: 12.5px; font-weight: 600; color: var(--faint); margin-right: 2px; }
.src-chip {
  display: inline-flex; align-items: center; gap: 5px;
  font: 500 12.5px/1.3 inherit; color: var(--accent); background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent);
  border-radius: 6px; padding: 4px 9px; cursor: pointer;
}
.src-chip:hover { filter: brightness(0.95); }
.filters { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0 0 22px; padding: 10px 12px; background: var(--tint); border-radius: 10px; }
.flab { font-size: 12px; font-weight: 600; color: var(--faint); margin: 0 2px 0 4px; }
.fsep { width: 1px; height: 18px; background: var(--rule); margin: 0 6px; }
.pill {
  display: inline-flex; align-items: center; gap: 5px;
  font: 500 13px/1.25 inherit; border: 1px solid transparent; background: transparent;
  color: var(--mute); border-radius: 7px; padding: 5px 10px; cursor: pointer;
}
.pill:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 5%, transparent); }
.pill[aria-pressed="true"] { background: var(--card); border-color: var(--rule); color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
.ico { width: 15px; height: 15px; flex: 0 0 auto; display: inline-block; vertical-align: -2px; }
.ico-act { color: var(--act); }
.ico-law { color: var(--law); }
.ico-hold { color: var(--faint); }
.ico-mac { color: var(--mac); }
section.sec { margin-top: 32px; }
section.sec:first-of-type { margin-top: 10px; }
.sec-head {
  display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap;
  padding-bottom: 8px; border-bottom: 1.5px solid var(--rule); margin-bottom: 8px;
}
section.sec.s-act .sec-head { border-bottom-color: color-mix(in srgb, var(--act) 45%, var(--rule)); }
section.sec.s-law .sec-head { border-bottom-color: color-mix(in srgb, var(--law) 45%, var(--rule)); }
.sec-head h2 { display: inline-flex; align-items: center; gap: 8px; margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.015em; color: var(--ink); }
.sec-head h2 .n { color: var(--faint); font-weight: 600; font-size: 15px; }
.sec-head .sc { font-size: 12.5px; font-weight: 600; color: var(--mute); font-variant-numeric: tabular-nums; }
.sec-note { font-size: 13.5px; color: var(--mute); margin: 0 0 14px; }
.subblock { margin-bottom: 20px; }
.subh { display: flex; justify-content: space-between; align-items: baseline; font-size: 14px; font-weight: 700; color: var(--head); margin: 16px 0 6px; padding: 0 6px; }
.subh .sc { font-size: 12px; font-weight: 600; color: var(--faint); font-variant-numeric: tabular-nums; }
ul.clist { list-style: none; margin: 0; padding: 0; }
li.citem {
  display: grid; grid-template-columns: 22px 18px 1fr; gap: 0 10px;
  padding: 11px 8px; border-bottom: 1px solid var(--rule-soft); border-radius: 8px;
  align-items: start; transition: background 120ms ease;
}
li.citem:hover { background: var(--tint); }
li.citem:last-child { border-bottom-color: transparent; }
li.citem.hidden, .subblock.hidden, section.sec.hidden { display: none; }
li.citem input[type="checkbox"] { width: 17px; height: 17px; margin: 2px 0 0; accent-color: var(--accent); cursor: pointer; }
.cico { display: inline-flex; align-items: center; justify-content: center; margin-top: 3px; }
.cbody { min-width: 0; }
.cbody label { display: block; cursor: pointer; }
.ct { display: block; font-size: 14.5px; font-weight: 600; line-height: 1.38; color: var(--ink); }
.csub { display: block; font-size: 13px; line-height: 1.48; color: var(--mute); margin-top: 2px; }
li.citem.done .ct { color: var(--faint); text-decoration: line-through; }
li.citem.done .csub { color: var(--faint); opacity: 0.72; }
li.citem.done .cico { opacity: 0.4; }
.lnote { margin-top: 8px; }
.lnote input[type="text"] {
  font: inherit; font-size: 13.5px; color: var(--ink); background: var(--field-bg);
  border: 1px solid var(--field-line); border-radius: 7px; padding: 7px 11px; width: 100%;
}
.lnote input[type="text"]::placeholder { color: var(--faint); }
.lnote input[type="text"]:focus { outline: 2px solid var(--accent); outline-offset: 1px; border-color: var(--accent); }
details.ref-drawer {
  margin-top: 30px;
  border: 1px solid var(--rule);
  border-radius: 10px;
  background: var(--tint);
}
details.ref-drawer summary {
  display: flex; align-items: center; gap: 8px;
  padding: 12px 16px; cursor: pointer; font-size: 14px; font-weight: 600; color: var(--mac);
  list-style: none;
}
details.ref-drawer summary::-webkit-details-marker { display: none; }
details.ref-drawer summary .hint { margin-left: auto; font-size: 12px; font-weight: 500; color: var(--faint); }
.ref-body { padding: 4px 16px 16px; }
.ref-sub { font-size: 13px; font-weight: 700; color: var(--head); margin: 14px 0 6px; }
.mac-list { list-style: none; margin: 0; padding: 0; font-size: 13px; }
.mac-list li { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 6px 0; border-bottom: 1px solid var(--rule); }
.mac-list li:last-child { border-bottom: 0; }
.mac-list .mn { font-weight: 600; color: var(--ink); }
.mac-list .mp { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 11.5px; color: var(--faint); }
.refgrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 10px; }
.refcard { background: var(--card); border: 1px solid var(--rule); border-radius: 8px; padding: 10px 12px; }
.refcard h3 { margin: 0 0 5px; font-size: 13px; font-weight: 700; color: var(--head); }
.refcard p { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--mute); }
@media (max-width: 720px) {
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpi:nth-child(3) { padding-left: 0; border-left: 0; border-top: 1px solid var(--rule); }
  .kpi:nth-child(4) { border-top: 1px solid var(--rule); }
  .refgrid { grid-template-columns: 1fr; }
  .fsep { display: none; }
}
</style>
</head>
<body>
<svg style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none" aria-hidden="true">
  <symbol id="i-act" viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></symbol>
  <symbol id="i-hold" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/></symbol>
  <symbol id="i-law" viewBox="0 0 16 16"><path d="M8 2v12M3 5h10M4 5l-2 5h4zM12 5l-2 5h4z" fill="none" stroke="currentColor" stroke-width="1.4"/></symbol>
  <symbol id="i-ok" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="currentColor"/><path d="M5 8l2 2 4-4" fill="none" stroke="#fff" stroke-width="1.6"/></symbol>
</svg>
<main class="page">
  <h1>Bakery Lease Renewal Checklist</h1>
  <p class="lead">Every paper the landlord asks for before the renewal meeting. <strong>Tick each</strong> one as it lands in the binder; the counts above the list update as you go.</p>
  <div class="kpis">
    <div class="kpi k-act"><div class="v num" id="k-act">9 left</div><div class="l"><svg class="ico ico-act"><use href="#i-act"/></svg>Prepare next</div></div>
    <div class="kpi k-law"><div class="v num" id="k-law">3 left</div><div class="l"><svg class="ico ico-law"><use href="#i-law"/></svg>Ask advisor</div></div>
    <div class="kpi k-hold"><div class="v num" id="k-hold">2 left</div><div class="l"><svg class="ico ico-hold"><use href="#i-hold"/></svg>Hold or skip for now</div></div>
    <div class="kpi k-acc"><div class="v num" id="k-done">6 / 20</div><div class="l" id="k-pct">30% done</div></div>
  </div>
  <div class="sources">
    <span class="src-label">Files</span>
    <button type="button" class="src-chip" data-file-id="file_bk_lease">Old lease</button>
    <button type="button" class="src-chip" data-file-id="file_bk_floorplan">Floor plan</button>
    <button type="button" class="src-chip" data-file-id="file_bk_insurance">Insurance</button>
    <button type="button" class="src-chip" data-file-id="file_bk_permit">Oven permit</button>
    <button type="button" class="src-chip" data-file-id="file_bk_ana_id">Ana ID card</button>
    <button type="button" class="src-chip" data-file-id="file_bk_ben_id">Ben ID card</button>
    <button type="button" class="src-chip" data-file-id="file_bk_checklist_md">checklist.md</button>
    <button type="button" class="src-chip" data-file-id="file_bk_q1">Q1 sales</button>
    <button type="button" class="src-chip" data-file-id="file_bk_q2">Q2 sales</button>
    <button type="button" class="src-chip" data-file-id="file_bk_q3">Q3 sales</button>
  </div>
  <div class="filters" role="group" aria-label="Filter items">
    <span class="flab">View</span>
    <button type="button" class="pill" data-f="status" data-v="all" aria-pressed="true">All</button>
    <button type="button" class="pill" data-f="status" data-v="remaining">Unchecked</button>
    <button type="button" class="pill" data-f="status" data-v="act"><svg class="ico ico-act"><use href="#i-act"/></svg>Prepare next</button>
    <button type="button" class="pill" data-f="status" data-v="law"><svg class="ico ico-law"><use href="#i-law"/></svg>Ask advisor</button>
    <button type="button" class="pill" data-f="status" data-v="hold"><svg class="ico ico-hold"><use href="#i-hold"/></svg>Hold / skip</button>
    <span class="fsep"></span>
    <span class="flab">Who</span>
    <button type="button" class="pill" data-f="owner" data-v="all" aria-pressed="true">Everyone</button>
    <button type="button" class="pill" data-f="owner" data-v="forms">Forms</button>
    <button type="button" class="pill" data-f="owner" data-v="ana">Ana</button>
    <button type="button" class="pill" data-f="owner" data-v="ben">Ben</button>
    <button type="button" class="pill" data-f="owner" data-v="shop">Shop</button>
  </div>
  <section class="sec s-act" data-section="01 Prepare Next">
    <div class="sec-head"><h2><span class="n">01</span>Prepare next for the meeting</h2><span class="sc"></span></div>
    <p class="sec-note">Papers we can gather ourselves this week, before anything goes to the advisor.</p>
    <div class="subblock">
      <div class="subh"><span>Forms the landlord sends</span><span class="sc"></span></div>
      <ul class="clist">
        <li class="citem" data-status="act" data-owner="forms">
          <input type="checkbox" data-field="chk_f_renewal" id="chk_f_renewal">
          <span class="cico" title="Prepare next"><svg class="ico ico-act"><use href="#i-act"/></svg></span>
          <div class="cbody"><label for="chk_f_renewal"><span class="ct">Renewal form, pages one to three</span><span class="csub">Signed by both owners; the landlord keeps the original copy.</span></label></div>
        </li>
        <li class="citem" data-status="act" data-owner="forms">
          <input type="checkbox" data-field="chk_f_tenant" id="chk_f_tenant">
          <span class="cico" title="Prepare next"><svg class="ico ico-act"><use href="#i-act"/></svg></span>
          <div class="cbody"><label for="chk_f_tenant"><span class="ct">Tenant details sheet with phone numbers</span><span class="csub">Two contacts for after-hours alarms and deliveries at the back door.</span></label></div>
        </li>
      </ul>
    </div>
    <div class="subblock">
      <div class="subh"><span>Ana gathers</span><span class="sc"></span></div>
      <ul class="clist">
        <li class="citem" data-status="act" data-owner="ana">
          <input type="checkbox" data-field="chk_a_bank" id="chk_a_bank">
          <span class="cico" title="Prepare next"><svg class="ico ico-act"><use href="#i-act"/></svg></span>
          <div class="cbody"><label for="chk_a_bank"><span class="ct">Bank letter for the deposit</span><span class="csub">Ask the branch for a dated letter that names the shop account.</span></label></div>
        </li>
        <li class="citem done" data-status="act" data-owner="ana">
          <input type="checkbox" data-field="chk_a_insurance" id="chk_a_insurance" checked>
          <span class="cico" title="Prepare next"><svg class="ico ico-act"><use href="#i-act"/></svg></span>
          <div class="cbody"><label for="chk_a_insurance"><span class="ct">Insurance certificate, this year</span><span class="csub">Saved as <code>insurance-2026.pdf</code> in the binder.</span></label></div>
        </li>
      </ul>
    </div>
    <p class="empty" hidden>Nothing matches these filters yet.</p>
  </section>
  <section class="sec s-law" data-section="02 Ask Advisor">
    <div class="sec-head"><h2><span class="n">02</span>Ask the advisor</h2><span class="sc"></span></div>
    <p class="sec-note">Questions to settle before anyone signs.</p>
    <div class="subblock">
      <ul class="clist">
        <li class="citem" data-status="law" data-owner="ben">
          <input type="checkbox" data-field="chk_b_clause" id="chk_b_clause">
          <span class="cico" title="Ask advisor"><svg class="ico ico-law"><use href="#i-law"/></svg></span>
          <div class="cbody"><label for="chk_b_clause"><span class="ct">Does the rent cap clause carry over?</span><span class="csub">The old lease says three percent a year.</span></label></div>
        </li>
      </ul>
    </div>
  </section>
</main>
<script>
(function(){
  var items = Array.prototype.slice.call(document.querySelectorAll("li.citem"));
  var filt = { status: "all", owner: "all" };
  function apply(){
    items.forEach(function(li){
      var chk = li.querySelector('input[type="checkbox"]').checked;
      li.classList.toggle("done", chk);
      var okO = filt.owner === "all" || li.getAttribute("data-owner") === filt.owner;
      var st = li.getAttribute("data-status");
      var okS = filt.status === "all" || (filt.status === "remaining" ? !chk : st === filt.status);
      li.classList.toggle("hidden", !(okO && okS));
    });
  }
  document.querySelectorAll(".pill").forEach(function(p){
    p.addEventListener("click", function(){
      var f = p.getAttribute("data-f");
      filt[f] = p.getAttribute("data-v");
      document.querySelectorAll('.pill[data-f="' + f + '"]').forEach(function(q){
        q.setAttribute("aria-pressed", q === p ? "true" : "false");
      });
      apply();
    });
  });
  document.addEventListener("change", apply, true);
  apply();
})();
</script>
</body>
</html>
`;
