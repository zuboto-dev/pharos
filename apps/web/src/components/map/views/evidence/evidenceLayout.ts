import { computeConnections, type ConnectionInput } from '@pharos/schema';
import type { AttachedFile } from '@pharos/schema';
import type { MapData, MapDecision, MapDocument, MapItem } from '../../types';

/**
 * Evidence: one row per report. Left to right: the tasks that point to it (small squares), the
 * report, the decision it backs, and the files it cites (nodes on the right, a curve from each
 * report). Reports that back a decision come first, then those that back none; a decision with
 * no report behind it gets a row of its own with an empty report slot. Every link is read
 * through `computeConnections`, the same graph the panels use.
 */

/** Column places and sizes on the plane (px at 100%). */
export const EV = {
  taskX: 0,
  taskW: 112,
  repX: 128,
  repW: 320,
  decX: 480,
  decW: 320,
  fileX: 880,
  fileW: 240,
  headH: 24,
  groupH: 24,
  groupGap: 12,
  rowH: 20,
  rowStep: 24,
  fileH: 40,
  fileGap: 8,
  footerH: 32,
  footerGap: 24,
  square: 8,
  squareGap: 3,
  /** At most this many squares before a "+N". */
  squaresMax: 8,
  /** File nodes shown at least, when more files than fit beside the rows; the rest fold into one. */
  filesMin: 8,
} as const;

export const EVIDENCE_W = EV.fileX + EV.fileW;

export interface EvidenceRow {
  /** Unique per row. */
  key: string;
  y: number;
  group: 'backed' | 'unbacked';
  /** The report shown on this row; absent on a second decision of the same report and on a decision with no report. */
  report?: MapDocument;
  /** The report this row belongs to (also on its second decision). */
  reportId?: string;
  /** A later decision of the report shown just above. */
  sameReport?: boolean;
  /** The tasks pointing to the report (only on the report's first row). */
  tasks: MapItem[];
  decision?: MapDecision;
}

export interface EvidenceFileNode {
  file: AttachedFile;
  y: number;
  /** Centres (y) of the report rows that cite it. */
  fromY: number[];
  reports: number;
  decisions: number;
  tasks: number;
}

/** The files past what fits beside the rows, as one node. */
export interface EvidenceMoreFiles {
  count: number;
  y: number;
  /** Centres (y) of the report rows that cite any of them (one per report). */
  fromY: number[];
  reports: number;
}

export interface EvidenceGroupLabel {
  group: 'backed' | 'unbacked';
  y: number;
  count: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EvidenceLayout {
  width: number;
  height: number;
  rows: EvidenceRow[];
  labels: EvidenceGroupLabel[];
  files: EvidenceFileNode[];
  moreFiles?: EvidenceMoreFiles;
  counts: {
    reports: number;
    backed: number;
    unbacked: number;
    decisions: number;
    decisionsWithoutReport: number;
    files: number;
    reportsCitingNoFile: number;
    reportsWithNoTask: number;
  };
  footerY: number;
  /** Where each thing sits ('task:…', 'report:…', 'decision:…', 'file:…'): its first place. */
  rects: Map<string, Rect>;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function computeEvidenceLayout(data: MapData): EvidenceLayout {
  const input: ConnectionInput = {
    stages: data.stages,
    items: data.items,
    documents: data.documents,
    decisions: data.decisions,
    files: data.files,
  };
  const reports = data.documents.filter((d) => !d.archivedAt);
  const stageIndex = new Map([...data.stages].sort((a, b) => a.order - b.order).map((s, i) => [s.id, i]));
  const itemById = new Map(data.items.map((i) => [i.id, i]));
  const decById = new Map(data.decisions.map((d) => [d.id, d]));

  const perReport = reports.map((doc) => {
    const c = computeConnections(input, { kind: 'report', id: doc.id });
    return {
      doc,
      // Back to the map's own objects (they carry the link lists)
      tasks: c.tasks.map((t) => itemById.get(t.id)).filter((t): t is MapItem => Boolean(t)),
      decisions: c.decisions
        .map((d) => decById.get(d.id))
        .filter((d): d is MapDecision => Boolean(d))
        .sort((a, b) => byText(a.updatedAt, b.updatedAt) || byText(a.id, b.id)),
      stage: c.stage ? (stageIndex.get(c.stage.id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER,
    };
  });
  // The study's order: by phase, then oldest change first
  perReport.sort(
    (a, b) => a.stage - b.stage || byText(a.doc.updatedAt, b.doc.updatedAt) || byText(a.doc.id, b.doc.id),
  );
  const backed = perReport.filter((r) => r.decisions.length > 0);
  const unbacked = perReport.filter((r) => r.decisions.length === 0);
  const lonely = data.decisions
    .filter((d) => computeConnections(input, { kind: 'decision', id: d.id }).reports.length === 0)
    .sort((a, b) => byText(a.updatedAt, b.updatedAt) || byText(a.id, b.id));

  const rows: EvidenceRow[] = [];
  const labels: EvidenceGroupLabel[] = [];
  const rects = new Map<string, Rect>();
  const place = (key: string, r: Rect) => {
    if (!rects.has(key)) rects.set(key, r);
  };
  const rowCentre = new Map<string, number>();

  let y = EV.headH;
  const addRow = (row: Omit<EvidenceRow, 'y'>) => {
    const full = { ...row, y };
    rows.push(full);
    if (row.report) {
      place(`report:${row.report.id}`, { x: EV.repX, y, w: EV.repW, h: EV.rowH });
      rowCentre.set(row.report.id, y + EV.rowH / 2);
      row.tasks.slice(0, EV.squaresMax).forEach((t, k) => {
        const x = EV.repX - 14 - EV.square - k * (EV.square + EV.squareGap);
        place(`task:${t.id}`, { x, y: y + (EV.rowH - EV.square) / 2, w: EV.square, h: EV.square });
      });
    }
    if (row.decision) place(`decision:${row.decision.id}`, { x: EV.decX, y, w: EV.decW, h: EV.rowH });
    y += EV.rowStep;
  };

  if (backed.length > 0 || lonely.length > 0) {
    labels.push({ group: 'backed', y, count: backed.length });
    y += EV.groupH;
    for (const r of backed) {
      r.decisions.forEach((dec, k) =>
        addRow({
          key: `${r.doc.id}:${dec.id}`,
          group: 'backed',
          report: k === 0 ? r.doc : undefined,
          reportId: r.doc.id,
          sameReport: k > 0,
          tasks: k === 0 ? r.tasks : [],
          decision: dec,
        }),
      );
    }
    for (const dec of lonely) addRow({ key: `:${dec.id}`, group: 'backed', tasks: [], decision: dec });
  }
  if (unbacked.length > 0) {
    if (labels.length > 0) y += EV.groupGap;
    labels.push({ group: 'unbacked', y, count: unbacked.length });
    y += EV.groupH;
    for (const r of unbacked) addRow({ key: `${r.doc.id}:`, group: 'unbacked', report: r.doc, reportId: r.doc.id, tasks: r.tasks });
  }
  const rowsTop = EV.headH + EV.groupH;
  const rowsBottom = y;

  // Files: read from the file's side, so a report cites what it names itself (not its decision's files)
  const reportIds = new Set(reports.map((d) => d.id));
  const citing = new Set<string>();
  const nodes: EvidenceFileNode[] = [];
  for (const file of data.files) {
    const c = computeConnections(input, { kind: 'file', id: file.id });
    const fromReports = c.reports.filter((d) => reportIds.has(d.id));
    if (fromReports.length === 0) continue;
    fromReports.forEach((d) => citing.add(d.id));
    const fromY = fromReports.map((d) => rowCentre.get(d.id)).filter((v): v is number => v !== undefined);
    const mid = fromY.reduce((s, v) => s + v, 0) / Math.max(1, fromY.length);
    nodes.push({
      file,
      y: mid - EV.fileH / 2,
      fromY,
      reports: fromReports.length,
      decisions: c.decisions.length,
      tasks: c.tasks.length,
    });
  }
  // As many as fit beside the rows (never fewer than filesMin), the most cited first; the rest fold
  const fit = Math.max(EV.filesMin, Math.floor((rowsBottom - rowsTop) / (EV.fileH + EV.fileGap)));
  const ranked = [...nodes].sort((a, b) => b.reports - a.reports || byText(a.file.name, b.file.name));
  const keep = ranked.length > fit ? ranked.slice(0, fit - 1) : ranked;
  const folded = ranked.slice(keep.length);
  const shown = nodes.filter((n) => keep.includes(n));
  // Each near its reports, none over another
  shown.sort((a, b) => a.y - b.y || byText(a.file.name, b.file.name));
  let next = rowsTop;
  for (const n of shown) {
    n.y = Math.round(Math.max(n.y, next));
    next = n.y + EV.fileH + EV.fileGap;
    rects.set(`file:${n.file.id}`, { x: EV.fileX, y: n.y, w: EV.fileW, h: EV.fileH });
  }
  let moreFiles: EvidenceMoreFiles | undefined;
  if (folded.length > 0) {
    const fromY = [...new Set(folded.flatMap((n) => n.fromY))].sort((a, b) => a - b);
    moreFiles = { count: folded.length, y: next, fromY, reports: fromY.length };
    next += EV.fileH + EV.fileGap;
  }
  const lastFile = next - EV.fileGap;
  const footerY = Math.max(lastFile + EV.footerGap, rowsBottom - EV.footerH);

  return {
    width: EVIDENCE_W,
    height: Math.max(rowsBottom, footerY + EV.footerH),
    rows,
    labels,
    files: shown,
    moreFiles,
    counts: {
      reports: reports.length,
      backed: backed.length,
      unbacked: unbacked.length,
      decisions: data.decisions.length,
      decisionsWithoutReport: lonely.length,
      files: nodes.length,
      reportsCitingNoFile: reports.filter((d) => !citing.has(d.id)).length,
      reportsWithNoTask: perReport.filter((r) => r.tasks.length === 0).length,
    },
    footerY,
    rects,
  };
}

/** One task's state, as one small square (the Plan's own colours). */
export type EvidenceTone = 'open' | 'progress' | 'done' | 'blocked';
export function taskTone(item: Pick<MapItem, 'status' | 'kind'>): EvidenceTone {
  if (item.status === 'done') return 'done';
  if (item.status === 'blocked' || item.kind === 'blocker') return 'blocked';
  if (item.status === 'in_progress') return 'progress';
  return 'open';
}
