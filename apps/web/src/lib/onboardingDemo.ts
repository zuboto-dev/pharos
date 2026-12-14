import { hashReportHtml, type WorkspaceData } from '@pharos/schema';

export const DEMO_PROJECT_ID = 'prj_demo_launch';
export const DEMO_DOC_ID = 'doc_demo_brief';
export const DEMO_DECISION_ID = 'dec_demo_rollout';

const DEMO_BRIEF_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Q1 Launch Readiness Brief</title></head>
<body>
<main class="page pharos-editorial">
  <header class="hero">
    <p class="eyebrow">FIRST VISUAL BRIEF · LIVE FROM AGENT</p>
    <h1>Q1 Launch Readiness</h1>
    <p class="lead">Core architecture is green across staging. One pricing-tier decision waits on you before public release.</p>
  </header>
  <section data-section="Readiness Score">
    <h2>Readiness Score</h2>
    <p>Four of five launch gates are complete. The remaining gate depends on locking the starter pricing bundle below.</p>
    <svg viewBox="0 0 420 110" width="100%" role="img" aria-label="Launch gate progress">
      <rect x="8" y="14" width="404" height="18" rx="3" fill="currentColor" opacity="0.12"/>
      <rect x="8" y="14" width="324" height="18" rx="3" fill="currentColor" opacity="0.85"/>
      <text x="12" y="54" font-size="13" fill="currentColor" font-weight="600">80% Complete · 4 of 5 gates verified</text>
      <text x="12" y="76" font-size="11" fill="currentColor" opacity="0.65">Completed: Auth, Telemetry, Docs, Perf · Waiting: Tier Packaging</text>
    </svg>
  </section>
  <section data-section="Next Move">
    <h2>Next Move</h2>
    <p>Review the open pricing decision in Inbox so both Claude and Codex can finalize checkout copy in parallel.</p>
  </section>
</main>
</body>
</html>`;

export function buildDemoWorkspaceWithProject(base: WorkspaceData): WorkspaceData {
  const now = new Date().toISOString();
  const sampleIds = new Set(base.projects.filter((p) => p.isSample).map((p) => p.id));
  const sampleOnly = {
    projects: base.projects.filter((p) => sampleIds.has(p.id)),
    stages: base.stages.filter((s) => sampleIds.has(s.projectId)),
    items: base.items.filter((i) => sampleIds.has(i.projectId)),
    documents: base.documents.filter((d) => sampleIds.has(d.projectId)),
    decisions: base.decisions.filter((d) => sampleIds.has(d.projectId)),
    files: base.files.filter((f) => sampleIds.has(f.projectId)),
    requests: base.requests.filter((r) => sampleIds.has(r.projectId)),
  };

  return {
    ...sampleOnly,
    projects: [
      {
        id: DEMO_PROJECT_ID,
        name: 'Q1 Launch Readiness',
        slug: 'q1-launch-readiness',
        category: 'Product',
        summary: 'Ship the public v1 release cleanly with docs, telemetry, and pricing locked.',
        goal: 'Green launch checklist with zero P0 blockers.',
        status: 'on_track',
        accent: 'blue',
        pinned: true,
        sortOrder: 0,
        currentStageId: 'stg_demo_2',
        isSample: false,
        updatedAt: now,
      },
      ...sampleOnly.projects,
    ],
    stages: [
      {
        id: 'stg_demo_1',
        projectId: DEMO_PROJECT_ID,
        title: 'M1 · Core Setup',
        order: 0,
        status: 'done',
        summary: 'Repository, CI, and staging container verified.',
      },
      {
        id: 'stg_demo_2',
        projectId: DEMO_PROJECT_ID,
        title: 'M2 · Beta Polish',
        order: 1,
        status: 'active',
        summary: 'Lock pricing packaging and finish docs.',
      },
      {
        id: 'stg_demo_3',
        projectId: DEMO_PROJECT_ID,
        title: 'M3 · Public Launch',
        order: 2,
        status: 'upcoming',
        summary: 'Publish announcement and monitor signup funnel.',
      },
      ...sampleOnly.stages,
    ],
    items: [
      {
        id: 'itm_demo_1',
        projectId: DEMO_PROJECT_ID,
        stageId: 'stg_demo_1',
        title: 'Provision staging server & SSL',
        kind: 'milestone',
        status: 'done',
        summary: 'Live HTTPS ingress verified with zero downtime.',
        outcomes: ['Staging URL reachable and healthy'],
        dependsOnItemIds: [],
        relatedDocumentIds: [DEMO_DOC_ID],
        evidenceFileIds: [],
        assignee: 'codex',
        reviewers: ['claude'],
        updatedAt: now,
      },
      {
        id: 'itm_demo_2',
        projectId: DEMO_PROJECT_ID,
        stageId: 'stg_demo_2',
        title: 'Finalize launch landing copy',
        kind: 'action',
        status: 'in_progress',
        summary: 'Align hero and pricing cards once tier packaging decision is approved.',
        doneWhen: 'Hero and pricing match locked tier table.',
        outcomes: [],
        dependsOnItemIds: ['itm_demo_1'],
        relatedDocumentIds: [DEMO_DOC_ID],
        evidenceFileIds: [],
        assignee: 'claude',
        reviewers: ['codex', 'owner'],
        priority: 'high',
        updatedAt: now,
      },
      {
        id: 'itm_demo_3',
        projectId: DEMO_PROJECT_ID,
        stageId: 'stg_demo_3',
        title: 'Publish v1 release notes',
        kind: 'action',
        status: 'open',
        summary: 'Draft public changelog and share announcement.',
        doneWhen: 'Release tag and changelog live.',
        outcomes: [],
        dependsOnItemIds: ['itm_demo_2'],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        reviewers: ['claude', 'owner'],
        updatedAt: now,
      },
      ...sampleOnly.items,
    ],
    documents: [
      {
        id: DEMO_DOC_ID,
        projectId: DEMO_PROJECT_ID,
        folder: 'Launch',
        topic: 'Launch',
        title: 'Q1 Launch Readiness Brief',
        kind: 'report',
        summary: 'First visual brief published by Antigravity summarizing launch readiness.',
        takeaway: '4 of 5 launch gates verified; 1 pricing-tier decision waiting on you.',
        certainty: 'sourced',
        html: DEMO_BRIEF_HTML,
        htmlHash: hashReportHtml(DEMO_BRIEF_HTML),
        sectionTitles: ['Readiness Score', 'Next Move'],
        sourceFileIds: [],
        qualityWarnings: [],
        pinned: true,
        updatedAt: now,
      },
      ...sampleOnly.documents,
    ],
    decisions: [
      {
        id: DEMO_DECISION_ID,
        projectId: DEMO_PROJECT_ID,
        documentId: DEMO_DOC_ID,
        stageId: 'stg_demo_2',
        title: 'Which launch packaging should we ship on day one?',
        context:
          'Both engineering and docs are ready; pick the tier structure so copy and billing can lock.',
        options: [
          {
            id: 'opt_oss_cloud',
            label: 'Free Local + Paid Cloud Waitlist',
            summary: 'Ship free open-source local first and collect hosted Cloud waitlist.',
            tradeoff: 'Zero billing delay and validates demand immediately, but defers hosted revenue.',
            recommended: true,
          },
          {
            id: 'opt_direct_billing',
            label: 'Wait for Direct Cloud Billing',
            summary: 'Hold launch two weeks until Stripe checkout is live.',
            tradeoff: 'Captures hosted revenue on day one, but delays community feedback.',
          },
        ],
        status: 'open',
        sourceFileIds: [],
        updatedAt: now,
      },
      ...sampleOnly.decisions,
    ],
  };
}
