import { WorkspaceDataSchema, type WorkspaceData } from '@pharos/schema';
import { sampleExplainedTermsReportHtml, sampleFillInReportHtml } from './seed-example-reports.js';

export interface SeedPayload {
  workspace: WorkspaceData;
  starterFiles: Array<{ fileId: string; content: string | Buffer }>;
}

/** Builds a small valid single-page PDF 1.4 buffer containing readable sample lines. */
function makeSamplePdf(title: string, lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamLines = [
    'BT',
    '/F1 16 Tf',
    '54 740 Td',
    `(${esc(title)}) Tj`,
    '/F1 11 Tf',
    '0 -26 Td',
    ...lines.flatMap((line) => [`(${esc(line)}) Tj`, '0 -18 Td']),
    'ET',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    `5 0 obj << /Length ${Buffer.byteLength(streamLines, 'utf-8')} >> stream\n${streamLines}\nendstream endobj`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf-8'));
    out += `${obj}\n`;
  }
  const xrefOffset = Buffer.byteLength(out, 'utf-8');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf-8');
}

function makeReportHtml(title: string, _scope: string, subtitle: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title}</title>
<style>
  :root{--bg:#fff;--card:#f8f8f6;--ink:#111315;--mute:#5f6672;--line:#e4e6ea;--accent:#1f4e9e;--accent-soft:#eef3fb;--ok:#1d6f42;--ok-soft:#ecf7f0;--warn:#9a5b13;--warn-soft:#fdf5e6;--danger:#b42318;--danger-soft:#fef0ef}
  html.dark{--bg:#0b0d11;--card:#131720;--ink:#f2f4f7;--mute:#9aa3b2;--line:#232936;--accent:#7aa7ff;--accent-soft:#16233d;--ok:#4ade80;--ok-soft:#0f281b;--warn:#fbbf24;--warn-soft:#2c210b;--danger:#f87171;--danger-soft:#2f1414}
  *{box-sizing:border-box}
  body{margin:0;padding:24px;font:13.5px/1.55 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;color:var(--ink);background:var(--bg)}
  .hero{border:1px solid var(--line);border-radius:10px;padding:18px 20px;background:var(--card)}
  .tag{display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;background:var(--accent-soft);color:var(--accent)}
  .tag.ok{background:var(--ok-soft);color:var(--ok)}
  .tag.warn{background:var(--warn-soft);color:var(--warn)}
  h1{margin:8px 0 4px;font-size:20px;letter-spacing:-.02em}
  .sub{color:var(--mute);margin:0}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:14px}
  .kpi{border:1px solid var(--line);border-radius:8px;padding:12px 14px;background:var(--card)}
  .kpi .v{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}
  .kpi .l{font-size:11px;color:var(--mute);text-transform:uppercase;letter-spacing:.05em}
  .sec{margin-top:14px;border:1px solid var(--line);border-radius:10px;padding:16px 18px;background:var(--card)}
  .sec h2{margin:0 0 10px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--mute)}
  table{width:100%;border-collapse:collapse;font-size:12.5px}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line)}
  th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--mute)}
  .src{display:inline-flex;align-items:center;gap:6px;margin-top:12px;padding:6px 10px;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--ink);font:600 12px/1 inherit;cursor:pointer}
  .src:hover{border-color:var(--accent);color:var(--accent)}
</style>
</head>
<body>
  <div class="hero">
    <h1>${title}</h1>
    <p class="sub">${subtitle}</p>
  </div>
  ${body}
</body>
</html>`;
}

export function createDemoSeed(): SeedPayload {
  const permitReport = makeReportHtml(
    'Escrow & Permit Readiness',
    'Studio Permit & Launch · Financials',
    '$118.4k (82%) verified across lease and build-out escrow; 1 countersigned receipt PDF left before Dec 21 lock.',
    `<div class="kpis">
      <div class="kpi"><div class="v">$145,000</div><div class="l">Committed Capital</div></div>
      <div class="kpi"><div class="v" style="color:var(--ok)">$118,400</div><div class="l">Escrow Verified (82%)</div></div>
      <div class="kpi"><div class="v" style="color:var(--warn)">$32,000</div><div class="l">Deposit #3 Pending PDF</div></div>
      <div class="kpi"><div class="v">14d</div><div class="l">To Packet Lock</div></div>
    </div>
    <div class="sec">
      <h2>Escrow Verification Waterfall</h2>
      <svg viewBox="0 0 640 86" width="100%" role="img" aria-label="Escrow verification bars">
        <rect x="0" y="14" width="640" height="22" rx="4" fill="var(--line)" opacity="0.55" />
        <rect x="0" y="14" width="522" height="22" rx="4" fill="var(--ok)" />
        <rect x="524" y="14" width="116" height="22" rx="4" fill="var(--warn)" opacity="0.85" />
        <text x="10" y="29" fill="#fff" font-size="11" font-weight="700">Verified: $118,400 (82%)</text>
        <text x="530" y="29" fill="#fff" font-size="11" font-weight="700">Deposit #3: $32k</text>
        <text x="0" y="58" fill="var(--mute)" font-size="11">Deposit #1 ($65k Stamped) + Deposit #2 ($48k Stamped) + Lease ($31.8k) · Deposit #3 awaiting escrow stamp.</text>
      </svg>
      <button class="src" data-file-id="file_prm_escrow">Open Escrow-Ledger-Summary.pdf</button>
    </div>`,
  );

  const remReport = makeReportHtml(
    'Batch 03 Audit Map',
    'Accessibility Audit · Audits',
    '142 of 160 PDFs pass WCAG / PDF-UA checks (88.8%); 3 complex financial tables and 1 low-DPI scan remain before Dec 10.',
    `<div class="kpis">
      <div class="kpi"><div class="v">142 / 160</div><div class="l">Files Passing</div></div>
      <div class="kpi"><div class="v" style="color:var(--ok)">88.8%</div><div class="l">Batch Readiness</div></div>
      <div class="kpi"><div class="v" style="color:var(--danger)">6</div><div class="l">Critical Exceptions</div></div>
      <div class="kpi"><div class="v" style="color:var(--warn)">2d</div><div class="l">To Delivery Cutoff</div></div>
    </div>
    <div class="sec">
      <h2>Remaining Exceptions</h2>
      <table>
        <thead><tr><th>Document</th><th>Batch</th><th>Issue</th><th>Status</th></tr></thead>
        <tbody>
          <tr><td>Q3-Consolidated-Tables.pdf</td><td>Batch 03</td><td>Nested table header scopes</td><td><span class="tag warn">Tagging</span></td></tr>
          <tr><td>Board-Minutes-2024.pdf</td><td>Batch 03</td><td>150 DPI scan (28 pages)</td><td><span class="tag">Decision Open</span></td></tr>
        </tbody>
      </table>
      <button class="src" data-file-id="file_rem_audit">Open Batch03-QA-Log.csv</button>
    </div>`,
  );

  const opsReport = makeReportHtml(
    'Q4 Runway & Renewals',
    'Company Operations · Finance',
    'Operating cash stands at $266.8k (14.5 months runway); unifying overlapping SaaS seats before Dec 16 saves $4,860/yr.',
    `<div class="kpis">
      <div class="kpi"><div class="v">$266.8k</div><div class="l">Operating Cash</div></div>
      <div class="kpi"><div class="v" style="color:var(--ok)">14.5 mo</div><div class="l">Net Runway</div></div>
      <div class="kpi"><div class="v" style="color:var(--ok)">$4,860/yr</div><div class="l">Renewal Savings</div></div>
      <div class="kpi"><div class="v">Dec 16</div><div class="l">Renewal Cutoff</div></div>
    </div>`,
  );

  const stratReport = makeReportHtml(
    'Market Landscape & Packaging',
    'Q1 Launch Strategy · Strategy',
    'Clear whitespace in calm visual progress & report workspaces for non-technical operators; Apache-2.0 local core recommended.',
    `<div class="kpis">
      <div class="kpi"><div class="v">4</div><div class="l">Research Playbooks</div></div>
      <div class="kpi"><div class="v">Apache-2.0</div><div class="l">Recommended Core</div></div>
      <div class="kpi"><div class="v">5–8</div><div class="l">Target Interviews</div></div>
      <div class="kpi"><div class="v">Open</div><div class="l">License Decision</div></div>
    </div>`,
  );

  const prodReport = makeReportHtml(
    'Architecture & M1–M3 Log',
    'Pharos Product · Blueprint',
    '4 desktop views, 6 local database tables + stored files, 7-agent-tool cap, and sandboxed bespoke HTML/SVG reports.',
    `<div class="kpis">
      <div class="kpi"><div class="v">4</div><div class="l">Desktop Views</div></div>
      <div class="kpi"><div class="v">6 + 1</div><div class="l">Database + Files</div></div>
      <div class="kpi"><div class="v">7</div><div class="l">Agent Tools Cap</div></div>
      <div class="kpi"><div class="v" style="color:var(--ok)">&lt; 12k</div><div class="l">LOC Ceiling</div></div>
    </div>
    <div class="sec">
      <h2>Locked Architecture Decisions</h2>
      <table>
        <thead><tr><th>Decision</th><th>Choice</th><th>Rationale</th></tr></thead>
        <tbody>
          <tr><td>Report Format</td><td>Bespoke HTML/SVG</td><td>Matches overview.html clarity; zero Markdown prose walls.</td></tr>
          <tr><td>Storage &amp; Agent Tools</td><td>Local database + 7 agent tools</td><td>One store on this computer; zero premature automation.</td></tr>
          <tr><td>Target Platform</td><td>Desktop Only</td><td>Focused spatial roadmap &amp; multi-pane inspection without mobile bloat.</td></tr>
        </tbody>
      </table>
      <button class="src" data-file-id="file_prod_charter">Open CHARTER-PRODUCT.md</button>
    </div>`,
  );

  const workspace = WorkspaceDataSchema.parse({
    projects: [
      {
        id: 'prj_permit',
        name: 'Studio Permit & Launch',
        slug: 'studio-permit-launch',
        category: 'Legal',
        summary: 'Escrow verification, exhibit compilation, and municipal permit filing.',
        goal: 'Lock verified permit binder by Dec 21 ahead of January site inspection.',
        status: 'attention',
        accent: 'rose',
        currentStageId: 'stg_prm_3',
        isSample: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'prj_rem',
        name: 'Accessibility Audit',
        slug: 'accessibility-audit',
        category: 'Compliance',
        summary: 'WCAG and PDF/UA remediation across 160 client files in 4 batches.',
        goal: 'Complete final table tagging, OCR cleanup, and compliance sign-off by Dec 10.',
        status: 'attention',
        accent: 'teal',
        currentStageId: 'stg_rem_3',
        isSample: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'prj_ops',
        name: 'Company Operations',
        slug: 'company-operations',
        category: 'Operations',
        summary: 'Cash runway, SaaS vendor contracts, and annual entity filings.',
        goal: 'Maintain 12+ months runway, consolidate overlapping tools by Dec 16, and prep Q1 filings.',
        status: 'on_track',
        accent: 'amber',
        currentStageId: 'stg_ops_2',
        isSample: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'prj_strat',
        name: 'Q1 Launch Strategy',
        slug: 'q1-launch-strategy',
        category: 'Strategy',
        summary: 'Market landscape, non-technical customer research, packaging model, and docs.',
        goal: 'Validate positioning with non-technical operators and finalize packaging tiers.',
        status: 'on_track',
        accent: 'violet',
        currentStageId: 'stg_strat_1',
        isSample: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'prj_prod',
        name: 'Pharos Product',
        slug: 'pharos-product',
        category: 'Product',
        summary: 'Desktop progress viewer, folder library, local database, and 7 agent tools.',
        goal: 'Pass 1-week daily-use gate before any automation expansion.',
        status: 'on_track',
        accent: 'blue',
        currentStageId: 'stg_prod_2',
        updatedAt: '2026-12-08',
        isSample: true,
      },
    ],
    stages: [
      {
        id: 'stg_prm_1',
        projectId: 'prj_permit',
        title: 'Site & Plan',
        order: 0,
        status: 'done',
        summary: 'Commercial site reserved, zoning checked, and build-out plan signed off.',
        targetDate: '2026-11-18',
      },
      {
        id: 'stg_prm_2',
        projectId: 'prj_permit',
        title: 'Escrow Spend',
        order: 1,
        status: 'done',
        summary: 'Studio lease executed and committed funds deposited into escrow.',
        targetDate: '2026-12-02',
      },
      {
        id: 'stg_prm_3',
        projectId: 'prj_permit',
        title: 'Evidence Lock',
        order: 2,
        status: 'active',
        summary: 'Close final escrow receipt, structural certification, and exhibit index.',
        targetDate: '2026-12-21',
      },
      {
        id: 'stg_prm_4',
        projectId: 'prj_permit',
        title: 'Board Filing',
        order: 3,
        status: 'upcoming',
        summary: 'Submit municipal permit packet and confirm review slot.',
        targetDate: '2027-01-05',
      },
      {
        id: 'stg_prm_5',
        projectId: 'prj_permit',
        title: 'Inspection',
        order: 4,
        status: 'upcoming',
        summary: 'Complete pre-walkthrough and attend final site inspection.',
        targetDate: '2027-01-26',
      },

      {
        id: 'stg_rem_1',
        projectId: 'prj_rem',
        title: 'Intake Audit',
        order: 0,
        status: 'done',
        summary: 'Cataloged 160 client PDFs into 4 delivery batches.',
        targetDate: '2026-11-22',
      },
      {
        id: 'stg_rem_2',
        projectId: 'prj_rem',
        title: 'Batches 01–02',
        order: 1,
        status: 'done',
        summary: '85 handbooks and forms remediated and signed off.',
        targetDate: '2026-12-03',
      },
      {
        id: 'stg_rem_3',
        projectId: 'prj_rem',
        title: 'Batch 03 & OCR',
        order: 2,
        status: 'active',
        summary: 'Fix complex financial table tags and legacy scanned appendices.',
        targetDate: '2026-12-10',
      },
      {
        id: 'stg_rem_4',
        projectId: 'prj_rem',
        title: 'Final Sign-Off',
        order: 3,
        status: 'upcoming',
        summary: 'Manual screen-reader audit and compliance certificate delivery.',
        targetDate: '2026-12-14',
      },

      {
        id: 'stg_ops_1',
        projectId: 'prj_ops',
        title: 'Q4 Ledger Close',
        order: 0,
        status: 'done',
        summary: 'Cash balance reconciled and runway verified at 14.5 months.',
        targetDate: '2026-12-01',
      },
      {
        id: 'stg_ops_2',
        projectId: 'prj_ops',
        title: 'Vendor Renewals',
        order: 1,
        status: 'active',
        summary: 'Consolidate overlapping SaaS seats before Dec 16 auto-renewal.',
        targetDate: '2026-12-16',
      },
      {
        id: 'stg_ops_3',
        projectId: 'prj_ops',
        title: 'Q1 Filings',
        order: 2,
        status: 'upcoming',
        summary: 'Accountant handoff for contractor tax forms and annual report.',
        targetDate: '2027-01-31',
      },

      {
        id: 'stg_strat_1',
        projectId: 'prj_strat',
        title: 'Playbooks',
        order: 0,
        status: 'active',
        summary: 'Finalize research playbooks and core discovery questions.',
        targetDate: '2026-12-12',
      },
      {
        id: 'stg_strat_2',
        projectId: 'prj_strat',
        title: 'Market & Tiers',
        order: 1,
        status: 'upcoming',
        summary: 'Publish market matrix and packaging comparisons into library.',
        targetDate: '2026-12-19',
      },
      {
        id: 'stg_strat_3',
        projectId: 'prj_strat',
        title: 'Demos & Launch',
        order: 2,
        status: 'upcoming',
        summary: 'Conduct live user demos and publish lean launch kit.',
        targetDate: '2027-01-09',
      },

      {
        id: 'stg_prod_1',
        projectId: 'prj_prod',
        title: 'M1 · Prototype',
        order: 0,
        status: 'active',
        summary: 'Desktop 4-view UI, Sensecape roadmap, and design system polish.',
        targetDate: '2026-12-09',
      },
      {
        id: 'stg_prod_2',
        projectId: 'prj_prod',
        title: 'M2 · Local Database',
        order: 1,
        status: 'done',
        summary: '6 core tables, local file store, CSP HTML route, and live SSE.',
        targetDate: '2026-12-10',
      },
      {
        id: 'stg_prod_3',
        projectId: 'prj_prod',
        title: 'M3 · Agent Tools',
        order: 2,
        status: 'done',
        summary: '7 agent tools and Visual Report Style Guide.',
        targetDate: '2026-12-11',
      },
      {
        id: 'stg_prod_4',
        projectId: 'prj_prod',
        title: 'M4 · Use Gate',
        order: 3,
        status: 'upcoming',
        summary: '1-week live daily use prior to any automation expansion.',
        targetDate: '2026-12-18',
      },
    ],
    items: [
      {
        id: 'itm_prm_1',
        projectId: 'prj_permit',
        stageId: 'stg_prm_1',
        title: 'Studio Build-Out Plan',
        kind: 'milestone',
        status: 'done',
        summary: 'Architect-reviewed floor plan and occupancy projection.',
        outcomes: ['2,400 sq ft floor plan & egress map signed off'],
        dependsOnItemIds: [],
        relatedDocumentIds: ['doc_prm_escrow'],
        evidenceFileIds: ['file_prm_escrow'],
        updatedAt: '2026-11-18',
      },
      {
        id: 'itm_prm_2',
        projectId: 'prj_permit',
        stageId: 'stg_prm_2',
        title: 'Escrow Deposits #1 & #2',
        kind: 'milestone',
        status: 'done',
        assignee: 'owner', reviewers: ['Claude'], createdBy: 'owner', createdAt: '2026-11-18T15:00:00.000Z', startedAt: '2026-11-19T15:00:00.000Z', doneAt: '2026-11-24T18:00:00.000Z',
        summary: '$113,000 deposited and bank-stamped in commercial escrow.',
        outcomes: ['Deposit #1 ($65k) & Deposit #2 ($48k) bank-stamped'],
        dependsOnItemIds: ['itm_prm_1'],
        relatedDocumentIds: ['doc_prm_escrow'],
        evidenceFileIds: ['file_prm_escrow'],
        updatedAt: '2026-12-02',
      },
      {
        id: 'itm_prm_3',
        projectId: 'prj_permit',
        stageId: 'stg_prm_3',
        title: 'Deposit #3 Escrow Receipt',
        kind: 'blocker',
        status: 'blocked',
        assignee: 'owner', priority: 'high', createdBy: 'Claude', createdAt: '2026-11-20T15:00:00.000Z', startedAt: '2026-11-25T15:00:00.000Z',
        dueDate: '2026-12-18',
        summary: 'Transfer settled ($32,000); awaiting countersigned escrow PDF.',
        outcomes: [],
        dependsOnItemIds: ['itm_prm_2'],
        relatedDocumentIds: ['doc_prm_escrow'],
        evidenceFileIds: ['file_prm_escrow'],
        updatedAt: '2026-12-08',
      },
      {
        id: 'itm_prm_4',
        projectId: 'prj_permit',
        stageId: 'stg_prm_3',
        title: 'Permit Packet Lock',
        kind: 'deadline',
        status: 'in_progress',
        assignee: 'Claude', reviewers: ['owner'], priority: 'high', createdBy: 'owner', createdAt: '2026-11-20T15:00:00.000Z', startedAt: '2026-12-03T15:00:00.000Z',
        dueDate: '2026-12-21',
        summary: 'All 22 exhibits cross-referenced to municipal cover brief.',
        outcomes: [],
        dependsOnItemIds: ['itm_prm_3'],
        relatedDocumentIds: ['doc_prm_escrow'],
        evidenceFileIds: ['file_prm_escrow'],
        updatedAt: '2026-12-08',
      },
      {
        id: 'itm_prm_5',
        projectId: 'prj_permit',
        stageId: 'stg_prm_4',
        title: 'Municipal Board Filing',
        kind: 'milestone',
        status: 'open',
        assignee: 'Codex', reviewers: ['Claude'], priority: 'low', createdBy: 'Claude', createdAt: '2026-12-04T15:00:00.000Z',
        dueDate: '2027-01-05',
        summary: 'Electronic submission and permit review fee confirmation.',
        outcomes: [],
        dependsOnItemIds: ['itm_prm_4'],
        relatedDocumentIds: ['doc_prm_escrow'],
        evidenceFileIds: [],
        updatedAt: '2026-12-08',
      },

      {
        id: 'itm_rem_1',
        projectId: 'prj_rem',
        stageId: 'stg_rem_2',
        title: 'Batches 01–02 Sign-Off',
        kind: 'milestone',
        status: 'done',
        summary: '85 handbooks and forms delivered with zero PAC errors.',
        outcomes: ['85/85 files signed off cleanly'],
        dependsOnItemIds: [],
        relatedDocumentIds: ['doc_rem_batch'],
        evidenceFileIds: ['file_rem_audit'],
        updatedAt: '2026-12-03',
      },
      {
        id: 'itm_rem_2',
        projectId: 'prj_rem',
        stageId: 'stg_rem_3',
        title: 'Batch 03 Table Tags',
        kind: 'blocker',
        status: 'blocked',
        dueDate: '2026-12-09',
        summary: '3 nested financial schedules require explicit header scope tagging.',
        outcomes: [],
        dependsOnItemIds: ['itm_rem_1'],
        relatedDocumentIds: ['doc_rem_batch'],
        evidenceFileIds: ['file_rem_audit'],
        updatedAt: '2026-12-08',
      },
      {
        id: 'itm_rem_3',
        projectId: 'prj_rem',
        stageId: 'stg_rem_3',
        title: 'Batch 03–04 Delivery',
        kind: 'deadline',
        status: 'in_progress',
        dueDate: '2026-12-10',
        summary: 'Deliver remaining 75 verified PDFs and exception log.',
        outcomes: [],
        dependsOnItemIds: ['itm_rem_2'],
        relatedDocumentIds: ['doc_rem_batch'],
        evidenceFileIds: ['file_rem_audit'],
        updatedAt: '2026-12-08',
      },

      {
        id: 'itm_ops_1',
        projectId: 'prj_ops',
        stageId: 'stg_ops_1',
        title: 'Q4 Ledger Close',
        kind: 'milestone',
        status: 'done',
        summary: 'Confirmed $266.8k operating balance and 14.5 months runway.',
        outcomes: ['Cash ledger reconciled'],
        dependsOnItemIds: [],
        relatedDocumentIds: ['doc_ops_runway'],
        evidenceFileIds: [],
        updatedAt: '2026-12-01',
      },
      {
        id: 'itm_ops_2',
        projectId: 'prj_ops',
        stageId: 'stg_ops_2',
        title: 'Renewal Cutoff Notice',
        kind: 'deadline',
        status: 'open',
        dueDate: '2026-12-16',
        summary: 'Cancel redundant suite before Dec 16 to capture $4,860/yr savings.',
        outcomes: [],
        dependsOnItemIds: ['itm_ops_1'],
        relatedDocumentIds: ['doc_ops_runway'],
        evidenceFileIds: [],
        updatedAt: '2026-12-08',
      },

      {
        id: 'itm_strat_1',
        projectId: 'prj_strat',
        stageId: 'stg_strat_1',
        title: 'Research Playbooks',
        kind: 'milestone',
        status: 'done',
        summary: '4 on-demand playbooks configured for market & customer discovery.',
        outcomes: ['Market, Customer, Packaging, and Synthesis playbooks finalized'],
        dependsOnItemIds: [],
        relatedDocumentIds: ['doc_strat_market'],
        evidenceFileIds: [],
        updatedAt: '2026-12-07',
      },
      {
        id: 'itm_strat_2',
        projectId: 'prj_strat',
        stageId: 'stg_strat_1',
        title: 'Research Scope Lock',
        kind: 'action',
        status: 'in_progress',
        dueDate: '2026-12-12',
        summary: 'Top 5 competitor and customer discovery questions queued.',
        doneWhen: 'Top 5 discovery questions are approved and linked to interview notes.',
        outcomes: [],
        dependsOnItemIds: ['itm_strat_1'],
        relatedDocumentIds: ['doc_strat_market'],
        evidenceFileIds: [],
        updatedAt: '2026-12-08',
      },

      {
        id: 'itm_prod_1',
        projectId: 'prj_prod',
        stageId: 'stg_prod_1',
        title: 'Clean Rebuild Architecture',
        kind: 'milestone',
        status: 'done',
        summary:
          'Initialized clean new code base with strict scope caps and zero background daemons.',
        outcomes: [
          'Lean TypeScript monorepo (@pharos/schema, @pharos/server, @pharos/web)',
          'Explicit charter scope caps locked',
        ],
        dependsOnItemIds: [],
        relatedDocumentIds: ['doc_prod_blueprint'],
        evidenceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-07',
      },
      {
        id: 'itm_prod_2',
        projectId: 'prj_prod',
        stageId: 'stg_prod_1',
        title: 'M1 Desktop Viewer & Design Pass',
        kind: 'action',
        status: 'in_progress',
        assignee: 'Gemini', reviewers: ['Claude'], priority: 'high', createdBy: 'owner', createdAt: '2026-12-05T15:00:00.000Z', startedAt: '2026-12-07T15:00:00.000Z',
        dueDate: '2026-12-09',
        summary:
          '4-view desktop prototype + Sensecape roadmap; ready for design-system & motion pass.',
        doneWhen: 'All 4 desktop views pass light and dark design-system checks.',
        outcomes: ['Portfolio ledger, Sensecape Canvas/Hierarchy roadmap, Library, Report Reader'],
        dependsOnItemIds: ['itm_prod_1'],
        relatedDocumentIds: ['doc_prod_blueprint'],
        evidenceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-08',
      },
      {
        id: 'itm_prod_3',
        projectId: 'prj_prod',
        stageId: 'stg_prod_2',
        title: 'Local Database & File Store',
        kind: 'milestone',
        status: 'done',
        dueDate: '2026-12-10',
        summary: 'Local database and files folder on this computer, safe report pages, and live updates.',
        outcomes: [
          '6 core tables in a local database, plus stored files',
          'Strict CSP /reports/:docId route + /api/files/:id/content streaming',
          'Live updates when another program changes the local database',
        ],
        dependsOnItemIds: ['itm_prod_1'],
        relatedDocumentIds: ['doc_prod_blueprint'],
        evidenceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-08',
      },
      {
        id: 'itm_prod_4',
        projectId: 'prj_prod',
        stageId: 'stg_prod_3',
        title: '7 Agent Tools & Style Guide',
        kind: 'milestone',
        status: 'done',
        dueDate: '2026-12-11',
        summary: 'Agent tools over the web and the command line, reporter skill, and 2 report examples.',
        outcomes: [
          'Capped at 7 agent tools, checked end to end',
          'pharos-reporter SKILL.md + Visual Report Style Guide + 2 HTML examples',
        ],
        dependsOnItemIds: ['itm_prod_3'],
        relatedDocumentIds: ['doc_prod_blueprint'],
        evidenceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-08',
      },
      {
        id: 'itm_prod_5',
        projectId: 'prj_prod',
        stageId: 'stg_prod_4',
        title: '1-Week Daily-Use Gate',
        kind: 'deadline',
        status: 'open',
        assignee: 'Claude', priority: 'normal', createdBy: 'Gemini', createdAt: '2026-12-07T15:00:00.000Z',
        dueDate: '2026-12-18',
        summary:
          '7 consecutive days managing live projects locally before any automation expansion.',
        outcomes: [],
        dependsOnItemIds: ['itm_prod_2', 'itm_prod_4'],
        relatedDocumentIds: ['doc_prod_blueprint'],
        evidenceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-08',
      },
    ],
    files: [
      {
        id: 'file_prm_escrow',
        projectId: 'prj_permit',
        name: 'Escrow-Ledger-Summary.pdf',
        folder: 'Financials',
        fileType: 'pdf',
        mimeType: 'application/pdf',
        sizeLabel: '1.1 KB',
        hasContent: true,
        certainty: 'confirmed',
        updatedAt: '2026-12-08',
        summary: 'Sample deposit ledger for 3 build-out escrow transfers ($145,000 total).',
        previewSections: [
          {
            heading: 'Escrow Schedule (Sample)',
            rows: [
              { label: 'Deposit #1 · Oct 14, 2026', value: '$65,000', badge: 'Stamped' },
              { label: 'Deposit #2 · Nov 04, 2026', value: '$48,000', badge: 'Stamped' },
              { label: 'Deposit #3 · Dec 01, 2026', value: '$32,000', badge: 'Pending PDF' },
            ],
          },
        ],
      },
      {
        id: 'file_rem_audit',
        projectId: 'prj_rem',
        name: 'Batch03-QA-Log.csv',
        folder: 'Audits',
        fileType: 'spreadsheet',
        mimeType: 'text/csv; charset=utf-8',
        sizeLabel: '320 B',
        hasContent: true,
        certainty: 'confirmed',
        updatedAt: '2026-12-08',
        summary: 'Automated PAC and manual QA export for Batch 03 exceptions.',
        previewSections: [
          {
            heading: 'Batch 03 QA',
            rows: [
              { label: 'Files audited', value: '45 PDFs' },
              { label: 'Passed', value: '33 PDFs (73%)', badge: 'Verified' },
              { label: 'Table header errors', value: '3 files', badge: 'Needs fix' },
            ],
          },
        ],
      },
      {
        id: 'file_prod_charter',
        projectId: 'prj_prod',
        name: 'CHARTER-PRODUCT.md',
        folder: 'Blueprint',
        fileType: 'note',
        mimeType: 'text/markdown; charset=utf-8',
        sizeLabel: '1.2 KB',
        hasContent: true,
        certainty: 'confirmed',
        updatedAt: '2026-12-08',
        summary: 'Locked Pharos architecture caps and milestone checklist.',
        previewSections: [
          {
            heading: 'Architecture Caps',
            rows: [
              { label: 'Audience', value: 'Non-technical builders', badge: 'Locked' },
              { label: 'Reports', value: 'Bespoke HTML/SVG (sandboxed)' },
              { label: 'Agent tools', value: '7 tools hard cap' },
            ],
          },
        ],
      },
    ],
    documents: [
      {
        id: 'doc_prm_capital',
        projectId: 'prj_permit',
        folder: 'Financials',
        title: 'Capital & Exhibit Readiness Brief',
        kind: 'brief',
        summary: 'Short brief with two underlined terms; a click asks for a plain explanation.',
        takeaway: 'Funds settled; the escrow receipt protects the Dec 21 filing binder lock.',
        certainty: 'confirmed',
        html: sampleExplainedTermsReportHtml,
        sourceFileIds: ['file_prm_escrow'],
        pinned: false,
        updatedAt: '2026-12-08',
      },
      {
        id: 'doc_prm_checklist',
        projectId: 'prj_permit',
        folder: 'Filing',
        title: 'Permit Documents Checklist',
        kind: 'checklist',
        summary: 'Fill-in checklist: tick each document and add a note; answers are saved with the report.',
        takeaway: 'Six documents to confirm before filing the permit.',
        certainty: 'confirmed',
        html: sampleFillInReportHtml,
        sourceFileIds: ['file_prm_escrow'],
        pinned: false,
        updatedAt: '2026-12-08',
      },
      {
        id: 'doc_prm_escrow',
        projectId: 'prj_permit',
        folder: 'Financials',
        title: 'Escrow & Permit Readiness',
        kind: 'report',
        summary: 'Escrow tracing, spend breakdown, and exhibit verification checklist.',
        takeaway: '$118.4k (82%) verified; 1 countersigned receipt PDF remaining before Dec 21.',
        certainty: 'confirmed',
        html: permitReport,
        sourceFileIds: ['file_prm_escrow'],
        pinned: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'doc_rem_batch',
        projectId: 'prj_rem',
        folder: 'Audits',
        title: 'Batch 03 Audit Map',
        kind: 'report',
        summary: 'Batch readiness and severity-filtered exception matrix.',
        takeaway: '142/160 files pass (88.8%); 6 critical errors left before Dec 10.',
        certainty: 'confirmed',
        html: remReport,
        sourceFileIds: ['file_rem_audit'],
        pinned: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'doc_ops_runway',
        projectId: 'prj_ops',
        folder: 'Finance',
        title: 'Q4 Runway & Renewals',
        kind: 'report',
        summary: 'Cash runway and SaaS seat consolidation comparison.',
        takeaway: '14.5 mo runway; vendor consolidation saves $4,860/yr.',
        certainty: 'confirmed',
        html: opsReport,
        sourceFileIds: [],
        pinned: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'doc_strat_market',
        projectId: 'prj_strat',
        folder: 'Market',
        title: 'Market Landscape & Packaging',
        kind: 'brief',
        summary: 'Competitive positioning and 3-tier packaging model.',
        takeaway: 'Whitespace in calm visual workspaces for non-technical operators.',
        certainty: 'sourced',
        html: stratReport,
        sourceFileIds: [],
        pinned: true,
        updatedAt: '2026-12-08',
      },
      {
        id: 'doc_prod_blueprint',
        projectId: 'prj_prod',
        folder: 'Blueprint',
        title: 'Architecture & M1–M3 Log',
        kind: 'brief',
        summary: 'Scope caps, locked architecture decisions, and Sprint 1 progress.',
        takeaway: '4 views, 6 local database tables + local files, 7 agent tools, sandboxed HTML reports.',
        certainty: 'confirmed',
        html: prodReport,
        sourceFileIds: ['file_prod_charter'],
        pinned: true,
        updatedAt: '2026-12-08',
      },
    ],
    requests: [
      {
        id: 'req_prm_1',
        projectId: 'prj_permit',
        documentId: 'doc_prm_escrow',
        targetFolder: 'Evidence',
        prompt:
          'Exhibit Index Matrix — map municipal permit requirements to attached PDFs and flag missing signatures.',
        kind: 'new_report',
        status: 'open',
        referenceFileIds: ['file_prm_escrow'],
        createdAt: '2026-12-08',
        updatedAt: '2026-12-08',
      },
      {
        id: 'req_rem_1',
        projectId: 'prj_rem',
        documentId: 'doc_rem_batch',
        targetFolder: 'Sign-Off',
        prompt: 'Batch 03 Handoff Brief — before/after error counts and client sign-off summary.',
        kind: 'new_report',
        status: 'open',
        referenceFileIds: ['file_rem_audit'],
        createdAt: '2026-12-08',
        updatedAt: '2026-12-08',
      },
    ],
    decisions: [
      {
        id: 'dec_prm_1',
        projectId: 'prj_permit',
        documentId: 'doc_prm_escrow',
        stageId: 'stg_prm_3',
        title: 'Deposit #3 Filing Timing',
        context:
          'Hold packet lock until Dec 18 for countersigned escrow PDF ($32,000), or lock immediately with provisional receipt.',
        options: [
          {
            id: 'opt_wait',
            label: 'Wait for Stamped Receipt',
            summary: 'Cleanest packet; avoids supplemental review delay.',
            tradeoff: 'Delays lock 3–4 days; still meets Dec 21 cutoff.',
            recommended: true,
          },
          {
            id: 'opt_provisional',
            label: 'File with Provisional Receipt',
            summary: 'Locks immediately; bring stamped copy to inspection.',
            tradeoff: 'Higher risk of municipal follow-up inquiry.',
          },
        ],
        status: 'open',
        sourceFileIds: ['file_prm_escrow'],
        dueDate: '2026-12-12',
        updatedAt: '2026-12-08',
      },
      {
        id: 'dec_ops_1',
        projectId: 'prj_ops',
        documentId: 'doc_ops_runway',
        stageId: 'stg_ops_2',
        title: 'Q4 SaaS Consolidation',
        context:
          'Two overlapping tools auto-renew Dec 16 ($11,280/yr). Unified plan drops cost to $6,420/yr.',
        options: [
          {
            id: 'opt_consolidate',
            label: 'Consolidate Plan ($6,420/yr)',
            summary: 'Saves $4,860/yr; preserves audit archive.',
            tradeoff: '~3 hrs folder migration before Dec 16.',
            recommended: true,
          },
          {
            id: 'opt_keep',
            label: 'Keep Both Suites ($11,280/yr)',
            summary: 'Zero migration effort this month.',
            tradeoff: 'Pays $4,860/yr for duplicate seats.',
          },
        ],
        status: 'open',
        sourceFileIds: [],
        dueDate: '2026-12-14',
        updatedAt: '2026-12-08',
      },
      {
        id: 'dec_prod_reports',
        projectId: 'prj_prod',
        documentId: 'doc_prod_blueprint',
        stageId: 'stg_prod_1',
        title: 'Visual Report Format',
        context: 'Choose how AI-authored reports are stored and rendered inside Pharos.',
        options: [
          {
            id: 'opt_html_svg',
            label: 'Bespoke Sandboxed HTML/SVG',
            summary: 'Visual clarity with custom diagrams, filters, and tooltips.',
            tradeoff: 'Requires CSP sandboxing and a concise visual style guide.',
            recommended: true,
          },
          {
            id: 'opt_markdown',
            label: 'Rendered Markdown',
            summary: 'Simple text authoring.',
            tradeoff: 'Produces walls of text; poor visual synthesis.',
          },
        ],
        status: 'decided',
        chosenOptionId: 'opt_html_svg',
        decidedBy: 'sample',
        ownerNote: 'Sample seed decision (charter baseline).',
        sourceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-07',
      },
      {
        id: 'dec_prod_stack',
        projectId: 'prj_prod',
        documentId: 'doc_prod_blueprint',
        stageId: 'stg_prod_2',
        title: 'Local Stack & Automation Cap',
        context:
          'Keep Pharos small, local-first, and free of background daemons until validated in daily use.',
        options: [
          {
            id: 'opt_option_b',
            label: 'One Local Database + 7 Agent Tools',
            summary:
              'One store on this computer, zero background runners before daily-use gate.',
            tradeoff: 'Manual agent handoff in Sprint 1 via agent tools or Copy Brief.',
            recommended: true,
          },
          {
            id: 'opt_daemon',
            label: 'Built-in Agent Runner & Queue',
            summary: 'Auto-runs agents from browser.',
            tradeoff: 'Adds operational complexity before viewer validation.',
          },
        ],
        status: 'decided',
        chosenOptionId: 'opt_option_b',
        decidedBy: 'sample',
        ownerNote: 'Sample seed decision (charter baseline).',
        sourceFileIds: ['file_prod_charter'],
        updatedAt: '2026-12-07',
      },
    ],
  });

  const starterFiles: Array<{ fileId: string; content: string | Buffer }> = [
    {
      fileId: 'file_prm_escrow',
      content: makeSamplePdf('Studio Permit & Launch — Escrow Deposit Log (Sample)', [
        'Deposit #1  |  Oct 14, 2026  |  $65,000  |  Stamped (Verified)',
        'Deposit #2  |  Nov 04, 2026  |  $48,000  |  Stamped (Verified)',
        'Deposit #3  |  Dec 01, 2026  |  $32,000  |  Settled — Awaiting Receipt PDF',
        'Total Build-Out Escrow: $145,000 (Fictional Example Attachment)',
      ]),
    },
    {
      fileId: 'file_rem_audit',
      content: [
        'file_name,batch,status,critical_errors,notes',
        'Q3-Consolidated-Tables.pdf,Batch 03,needs_fix,3,Nested table header scopes required',
        'Board-Minutes-2024.pdf,Batch 03,decision_open,2,150 DPI scan awaiting DOCX or OCR',
        'Employee-Handbook-2026.pdf,Batch 01,passed,0,PAC + NVDA verified',
      ].join('\n'),
    },
    {
      fileId: 'file_prod_charter',
      content: [
        '# Pharos — Architecture Caps (Summary)',
        '',
        '- Audience: Broader non-technical builders (desktop-first only)',
        '- Storage: one local database (6 core tables) and one local files folder on this computer',
        '- Reports: Self-contained interactive HTML/SVG served with strict CSP',
        '- Agent tools: 7 at most (list_projects, project_snapshot, list_inbox, upsert_progress, publish_document, attach_file, ask_decision)',
        '- Gate: 1-week real daily use (M4) before any automation expansion',
      ].join('\n'),
    },
  ];

  return { workspace, starterFiles };
}
