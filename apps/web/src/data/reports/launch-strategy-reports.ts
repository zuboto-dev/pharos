import { FILE_ICON_SVG, INFO_ICON_SVG, wrapVisualReport } from './report-frame-shell';

export const stratMarketLandscapeHtml = wrapVisualReport({
  title: 'Market Landscape',
  body: `
    <div class="card">
      <h1>Market Landscape</h1>
      <p class="sub" style="margin-top:4px">Existing project dashboards skew developer-only while general docs remain prose-heavy — leaving clear whitespace for non-technical operators.</p>
    </div>

    <div class="grid g2 sec">
      <div class="card">
        <h3>Positioning Matrix</h3>
        <svg viewBox="0 0 460 276" width="100%" aria-label="Competitive positioning matrix">
          <rect x="44" y="14" width="396" height="222" rx="8" fill="var(--s2)"/>
          <line x1="242" y1="14" x2="242" y2="236" stroke="var(--line)" stroke-dasharray="4 4"/>
          <line x1="44" y1="125" x2="440" y2="125" stroke="var(--line)" stroke-dasharray="4 4"/>
          <rect x="248" y="20" width="186" height="99" rx="6" fill="var(--accent-soft)"/>
          <text x="341" y="38" text-anchor="middle" font-size="10" font-weight="700" fill="var(--accent)" letter-spacing="0.06em">TARGET WHITESPACE</text>

          <circle cx="358" cy="68" r="13" fill="var(--accent)"/>
          <text x="358" y="72" text-anchor="middle" font-size="11" fill="#fff" font-weight="700">A</text>
          <text x="358" y="95" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--ink)">Target Product</text>

          <circle cx="118" cy="80" r="8" fill="var(--mute)"/>
          <text x="118" y="100" text-anchor="middle" font-size="10.5" fill="var(--mute)">Dev Dashboards</text>

          <circle cx="150" cy="180" r="8" fill="var(--faint)"/>
          <text x="150" y="200" text-anchor="middle" font-size="10.5" fill="var(--mute)">CLIs &amp; Markdown</text>

          <circle cx="332" cy="174" r="8" fill="var(--warn)"/>
          <text x="332" y="194" text-anchor="middle" font-size="10.5" fill="var(--mute)">General Wiki AI</text>

          <circle cx="290" cy="105" r="7" fill="var(--ok)"/>
          <text x="290" y="122" text-anchor="middle" font-size="10" fill="var(--mute)">Chat Artifacts</text>

          <text x="242" y="260" text-anchor="middle" font-size="11" font-weight="600" fill="var(--mute)">Developer-Only  ←  Audience  →  Non-Technical Operators</text>
          <text x="18" y="125" text-anchor="middle" font-size="11" font-weight="600" fill="var(--mute)" transform="rotate(-90 18 125)">Prose  ←  Visual Clarity  →  Executive</text>
        </svg>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <h3 style="margin:0">Signals by Certainty</h3>
          <div class="row" id="strat-filters">
            <button class="btn-filter active" data-c="all">All</button>
            <button class="btn-filter" data-c="confirmed">Confirmed</button>
            <button class="btn-filter" data-c="sourced">Sourced</button>
            <button class="btn-filter" data-c="hypothesis">Hypothesis</button>
          </div>
        </div>
        <div class="grid" style="gap:8px" id="strat-signals"></div>
        <div class="row" style="margin-top:12px">
          <button class="src-btn" data-file-id="file_strat_notes">${FILE_ICON_SVG} Competitor-Notes-Q1.md</button>
        </div>
      </div>
    </div>

    <div class="note">
      ${INFO_ICON_SVG}
      <div><b>Evidence Limit:</b> Synthesized from public documentation and sample interviews; Q1 operator sessions will test pricing tiers.</div>
    </div>
  `,
  script: `
    const sigs = [
      { title: 'Chat Artifacts Lack Persistence', detail: 'One-off visual outputs vanish across threads without folder structure or roadmap linkage.', c: 'confirmed' },
      { title: 'General Docs Stay Prose-Heavy', detail: 'Wiki tools still generate long text blocks requiring manual formatting.', c: 'sourced' },
      { title: 'Local-First Trust for Sensitive Work', detail: 'Legal, financial, and compliance dossiers resist uploading raw PDFs to third-party clouds.', c: 'hypothesis' },
      { title: 'Open Protocol Interoperability', detail: 'Operators routinely combine multiple AI tools across weekly workflows.', c: 'confirmed' }
    ];
    const chip = (c) => c === 'confirmed' ? '<span class="tag ok">Confirmed</span>' : c === 'sourced' ? '<span class="tag accent">Sourced</span>' : '<span class="tag warn">Hypothesis</span>';
    function draw(f) {
      const list = f === 'all' ? sigs : sigs.filter(s => s.c === f);
      document.getElementById('strat-signals').innerHTML = list.map(s => \`
        <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--line)">
          <div class="row" style="justify-content:space-between;margin-bottom:3px"><b style="font-size:12.5px">\${s.title}</b>\${chip(s.c)}</div>
          <div class="small sub">\${s.detail}</div>
        </div>\`).join('');
      window.pharos.notifyHeight();
    }
    document.getElementById('strat-filters').addEventListener('click', (e) => {
      const b = e.target.closest('[data-c]');
      if (!b) return;
      document.querySelectorAll('#strat-filters .btn-filter').forEach(el => el.classList.remove('active'));
      b.classList.add('active');
      draw(b.dataset.c);
    });
    draw('all');
  `,
});

export const stratTierModelReportHtml = wrapVisualReport({
  title: 'Packaging & Tier Model',
  body: `
    <div class="card">
      <span class="tag" style="margin-bottom:8px">Q1 Launch Strategy · Packaging</span>
      <h1>Packaging &amp; Tier Model</h1>
      <p class="sub" style="margin-top:4px">Keep the local desktop workspace open source; monetize hosted sharing, encrypted sync, and enterprise controls.</p>
    </div>
    <div class="grid g3 sec">
      <div class="card" style="border-top:2px solid var(--ok)">
        <span class="tag ok">Open Source</span>
        <h2 style="margin:10px 0 6px">Local Core</h2>
        <p class="sub small">Full desktop viewer, interactive roadmap, local database, local file previews, open agent tools.</p>
      </div>
      <div class="card" style="border-top:2px solid var(--accent)">
        <span class="tag accent">$15–$25 / mo</span>
        <h2 style="margin:10px 0 6px">Pro Sync &amp; Share</h2>
        <p class="sub small">Encrypted sync, read-only external links for clients/advisors, managed snapshots.</p>
      </div>
      <div class="card" style="border-top:2px solid var(--ink)">
        <span class="tag">Enterprise</span>
        <h2 style="margin:10px 0 6px">Private Workspace</h2>
        <p class="sub small">SSO/RBAC, private VPC deployment, audit logs, and custom operational templates.</p>
      </div>
    </div>
    <div class="card sec">
      <button class="src-btn" data-file-id="file_strat_brief">${FILE_ICON_SVG} Q1-Launch-Brief.md</button>
    </div>
  `,
});
