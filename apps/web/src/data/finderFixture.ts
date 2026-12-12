import type { WorkspaceData } from '@pharos/schema';

/**
 * A month of made-up work for the finder's scale checks: 9 projects, 40 phases, 1,500 tasks,
 * 300 reports with sections, 200 decisions and 300 files. The same every time (seeded).
 *
 * A few things are planted so a check can look for them:
 * - a task titled "Calibrate the harbour beacon lens" (title words);
 * - a task whose description alone holds the word "zephyrine";
 * - the task with id itm_fx_0777;
 * - a phase named "Quillfeather review" holding only two tasks (a path word);
 * - three more projects: "Beacon Survey" (section Field, under Harbor Permit, goal about buoys),
 *   "Payroll Cleanup" (category Bookkeeping, under Northstar Ops) and the archived "Old Harbor Permit".
 */
export const FINDER_FIXTURE_NOW = Date.parse('2026-12-09T12:00:00.000Z');

export const FIXTURE_TARGETS = {
  titleTask: 'itm_fx_0412',
  titleWords: 'harbour beacon',
  descriptionTask: 'itm_fx_1093',
  descriptionWord: 'zephyrine',
  idTask: 'itm_fx_0777',
  pathTask: 'itm_fx_1401',
  pathWord: 'quillfeather',
  pathStage: 'stg_fx_33',
  childProject: 'prj_fx_6',
  categoryProject: 'prj_fx_7',
  archivedProject: 'prj_fx_8',
} as const;

const VERBS = ['Review', 'Draft', 'Check', 'Update', 'Map', 'Test', 'Fix', 'Write', 'Plan', 'Measure', 'Clean', 'Move', 'Price', 'Sign', 'File'];
const NOUNS = ['ledger', 'permit', 'invoice', 'contract', 'roadmap', 'budget', 'schedule', 'survey', 'deposit', 'filing', 'payroll', 'lease', 'audit', 'report', 'backup', 'server', 'login', 'export', 'import', 'search', 'sidebar', 'library', 'inbox', 'release', 'checklist', 'notice', 'receipt', 'tax', 'quote', 'vendor'];
const ADJ = ['quarterly', 'missing', 'second', 'final', 'draft', 'shared', 'monthly', 'late', 'new', 'old', 'local', 'remote'];
const PROJECTS = ['Harbor Permit', 'Northstar Ops', 'Product Build', 'Cloud Move', 'Zoning Filing', 'Home Office'];
const TOPICS = ['Money', 'Legal', 'Design', 'Operations', 'Research'];
const SECTION_WORDS = ['Summary', 'Numbers', 'Risks', 'Timeline', 'Sources', 'Next steps', 'Open questions'];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const pad = (n: number, w = 4) => String(n).padStart(w, '0');

export function makeFinderFixture(now: number = FINDER_FIXTURE_NOW): WorkspaceData {
  const r = rng(42);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const daysAgo = (max: number) => new Date(now - Math.floor(r() * max * 86400000)).toISOString();

  const projects: WorkspaceData['projects'] = PROJECTS.map((name, p) => ({
    id: `prj_fx_${p}`,
    name,
    slug: `fx-${p}`,
    category: 'Work',
    summary: `${name} work`,
    goal: `Finish ${name.toLowerCase()}`,
    status: 'on_track',
    accent: 'blue',
    currentStageId: null,
    isSample: false,
    updatedAt: daysAgo(10),
  }));

  // 40 phases over 6 projects (7,7,7,7,6,6)
  const stages: WorkspaceData['stages'] = [];
  for (let s = 0; s < 40; s++) {
    const p = s % 6;
    const order = Math.floor(s / 6);
    stages.push({
      id: `stg_fx_${s}`,
      projectId: `prj_fx_${p}`,
      title: s === 33 ? 'Quillfeather review' : `${pick(ADJ)} ${pick(NOUNS)} phase ${order + 1}`.replace(/^\w/, (c) => c.toUpperCase()),
      order,
      status: order < 2 ? 'done' : order === 2 ? 'active' : 'upcoming',
      summary: 'Phase of the fixture',
    });
  }
  const otherStages = stages.filter((s) => s.id !== FIXTURE_TARGETS.pathStage);

  const items: WorkspaceData['items'] = [];
  for (let i = 0; i < 1500; i++) {
    const id = `itm_fx_${pad(i)}`;
    let stage = pick(otherStages);
    if (id === FIXTURE_TARGETS.pathTask || id === 'itm_fx_1402') stage = stages[33]!;
    const title =
      id === FIXTURE_TARGETS.titleTask
        ? 'Calibrate the harbour beacon lens'
        : `${pick(VERBS)} the ${pick(ADJ)} ${pick(NOUNS)} ${pick(NOUNS)}`;
    const status = pick(['done', 'done', 'open', 'in_progress', 'blocked'] as const);
    items.push({
      id,
      projectId: stage.projectId,
      stageId: stage.id,
      title,
      kind: 'action',
      status,
      summary:
        id === FIXTURE_TARGETS.descriptionTask
          ? `Move the ${pick(NOUNS)} notes into the zephyrine binder and check the ${pick(NOUNS)}.`
          : `The ${pick(ADJ)} ${pick(NOUNS)} needs a ${pick(NOUNS)} before the ${pick(NOUNS)} goes out.`,
      doneWhen: r() < 0.5 ? `The ${pick(NOUNS)} is signed off` : undefined,
      outcomes: r() < 0.3 ? [`${pick(VERBS)} ${pick(NOUNS)} done`] : [],
      dependsOnItemIds: [],
      relatedDocumentIds: [],
      evidenceFileIds: [],
      assignee: pick(['Claude', 'Gemini', 'Codex', 'owner']),
      updatedAt: daysAgo(45),
    });
  }

  const documents: WorkspaceData['documents'] = [];
  for (let d = 0; d < 300; d++) {
    const p = d % 6;
    const sections = Array.from({ length: 3 + (d % 3) }, (_, k) => `${SECTION_WORDS[(d + k) % SECTION_WORDS.length]} ${k + 1}`);
    const title = `${pick(ADJ)} ${pick(NOUNS)} ${pick(['brief', 'report', 'review', 'check'])} ${d + 1}`.replace(/^\w/, (c) => c.toUpperCase());
    documents.push({
      id: `doc_fx_${pad(d, 3)}`,
      projectId: `prj_fx_${p}`,
      folder: pick(TOPICS),
      title,
      kind: 'report',
      summary: `What the ${pick(NOUNS)} shows`,
      takeaway: `The ${pick(NOUNS)} is ${pick(['on time', 'late', 'short', 'ready'])}.`,
      certainty: 'sourced',
      html: `<article><h1>${title}</h1>${sections.map((s) => `<h2>${s}</h2><p>Text</p>`).join('')}</article>`,
      sourceFileIds: [],
      qualityWarnings: [],
      pinned: false,
      updatedAt: daysAgo(45),
    });
  }

  const decisions: WorkspaceData['decisions'] = [];
  for (let d = 0; d < 200; d++) {
    const p = d % 6;
    const open = r() < 0.3;
    decisions.push({
      id: `dec_fx_${pad(d, 3)}`,
      projectId: `prj_fx_${p}`,
      title: `${pick(['Choose', 'Keep', 'Drop', 'Pay'])} the ${pick(ADJ)} ${pick(NOUNS)}`,
      context: `Which ${pick(NOUNS)} to use for the ${pick(NOUNS)}.`,
      options: [
        { id: 'a', label: `Keep the ${pick(NOUNS)}`, summary: 'Keep it', recommended: true },
        { id: 'b', label: `Switch to a ${pick(NOUNS)}`, summary: 'Switch' },
      ],
      status: open ? 'open' : 'decided',
      ...(open ? {} : { chosenOptionId: 'a', decidedBy: 'owner' as const }),
      sourceFileIds: [],
      updatedAt: daysAgo(45),
    });
  }

  const files: WorkspaceData['files'] = [];
  for (let f = 0; f < 300; f++) {
    const p = f % 6;
    const name = `${pick(NOUNS)}-${pick(NOUNS)}-${f + 1}.${pick(['pdf', 'csv', 'png', 'md'])}`;
    files.push({
      id: `file_fx_${pad(f, 3)}`,
      projectId: `prj_fx_${p}`,
      name,
      folder: pick(TOPICS),
      fileType: name.endsWith('.pdf') ? 'pdf' : name.endsWith('.csv') ? 'spreadsheet' : name.endsWith('.png') ? 'image' : 'note',
      sizeLabel: `${10 + Math.floor(r() * 900)} KB`,
      locationType: 'local',
      location: `~/Work/${PROJECTS[p]}/${name}`,
      certainty: 'sourced',
      summary: `A ${pick(NOUNS)} the ${pick(NOUNS)} came from`,
      previewSections: [],
      updatedAt: daysAgo(45),
    });
  }
  // Each report lists one file as its source, so files have a place
  documents.forEach((doc, idx) => {
    const file = files[idx];
    if (file && file.projectId === doc.projectId) doc.sourceFileIds.push(file.id);
  });

  // Projects added after everything seeded, with fixed dates, so the seeded titles stay the same
  const fixed = (days: number) => new Date(now - days * 86400000).toISOString();
  projects.push(
    {
      id: FIXTURE_TARGETS.childProject,
      name: 'Beacon Survey',
      slug: 'fx-6',
      category: 'Work',
      sectionName: 'Field',
      parentProjectId: 'prj_fx_0',
      summary: 'Survey of the harbour beacons',
      goal: 'Chart every buoy in the bay',
      status: 'on_track',
      accent: 'blue',
      currentStageId: null,
      isSample: false,
      updatedAt: fixed(1),
    },
    {
      id: FIXTURE_TARGETS.categoryProject,
      name: 'Payroll Cleanup',
      slug: 'fx-7',
      category: 'Bookkeeping',
      parentProjectId: 'prj_fx_1',
      summary: 'Payroll records',
      goal: 'One payroll sheet per month',
      status: 'attention',
      accent: 'blue',
      currentStageId: null,
      isSample: false,
      updatedAt: fixed(3),
    },
    {
      id: FIXTURE_TARGETS.archivedProject,
      name: 'Old Harbor Permit',
      slug: 'fx-8',
      category: 'Work',
      summary: 'The first permit',
      goal: 'Close the 2025 harbour filing',
      status: 'paused',
      accent: 'blue',
      archivedAt: fixed(9),
      currentStageId: null,
      isSample: false,
      updatedAt: fixed(9),
    },
  );

  return { projects, stages, items, documents, requests: [], decisions, files };
}
