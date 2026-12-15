import type { AttachedFile, Decision, Item, PharosDocument, Stage } from './entities.js';
import { extractDeclarativeMotionFileIds } from './motion/html.js';

export type ConnectionEntityKind = 'task' | 'report' | 'decision' | 'file';

export interface ConnectionTarget {
  kind: ConnectionEntityKind;
  id: string;
}

export interface ConnectionInput {
  stages: readonly Stage[];
  items: readonly Item[];
  documents: readonly PharosDocument[];
  decisions: readonly Decision[];
  files: readonly AttachedFile[];
}

export interface ComputeConnectionsOptions {
  /** Include archived tasks and reports in connected lists (defaults to false). */
  includeArchived?: boolean;
}

export interface EntityConnections {
  target: ConnectionTarget;
  projectId: string | null;
  stage: Stage | null;
  /** Direct upstream blockers/dependencies (populated when target.kind === 'task'). */
  upstreamTasks: Item[];
  /** Direct downstream dependents (populated when target.kind === 'task'). */
  downstreamTasks: Item[];
  /** Connected tasks (populated for report, decision, and file targets). */
  tasks: Item[];
  reports: PharosDocument[];
  decisions: Decision[];
  files: AttachedFile[];
  totalCount: number;
}

export interface ExtractedReportReferences {
  fileIds: string[];
  itemIds: string[];
}

const DATA_FILE_ID_RE = /\bdata-file-id\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
const DATA_ITEM_ID_RE = /\bdata-item-id\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
const MEDIA_FILE_URL_ATTR_RE =
  /\b(?:src|poster|data-mo-poster|data-pharos-poster|data-impulse-poster|data-audio-src|data-poster-src)\s*=\s*(?:"([^"]*\/api\/files\/[^"]+)"|'([^']*\/api\/files\/[^']+)')/gi;
const REF_SEGMENT_RE =
  /<!--[\s\S]*?-->|<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>|<(style|pre|code|textarea|template)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\3\s*>|<[a-zA-Z][a-zA-Z0-9:-]*(?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?>/gi;
const NON_EXEC_SCRIPT_TYPE_RE =
  /\btype\s*=\s*(?:"(?!text\/javascript\b|application\/javascript\b|module\b)[^"]+"|'(?!text\/javascript\b|application\/javascript\b|module\b)[^']+')/i;
const SCRIPT_MEDIA_LITERAL_RE =
  /(?:"(\/api\/files\/[A-Za-z0-9_%-]+\/content(?:\?[^#"\\]*)?(?:#[^"\\]*)?)"|'(\/api\/files\/[A-Za-z0-9_%-]+\/content(?:\?[^#'\\]*)?(?:#[^'\\]*)?)')/g;
const PHAROS_FILE_CONTENT_PATH_RE = /^\/api\/files\/([A-Za-z0-9_%-]+)\/content(?:[?#].*)?$/;

function extractFileIdFromMediaUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  const match = PHAROS_FILE_CONTENT_PATH_RE.exec(trimmed);
  if (!match) return null;
  try {
    const decoded = decodeURIComponent(match[1]!).trim();
    return /^[A-Za-z0-9_-]{2,80}$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'else',
  'do',
]);
const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

/**
 * Replaces JS `//` line comments and `/* ... *\/` block comments with same-length spaces (preserving
 * line breaks and exact character offsets!) while preserving string literals (`"..."`, `'...'`,
 * `` `...` ``) and JS regex literals (`/.../`, including after control-flow `if (...) /'/`).
 */
export function stripJsCommentsPreservingStrings(code: string): string {
  const parts: string[] = [];
  const len = code.length;
  let i = 0;
  let expectRegex = true;
  let pendingControlParen = false;
  const parenAfterControl: boolean[] = [];

  const isIdentChar = (c: number) =>
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36;

  while (i < len) {
    const ch = code[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      const quote = ch;
      i += 1;
      while (i < len) {
        const c = code[i]!;
        if (c === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      parts.push(code.slice(start, i));
      expectRegex = false;
      pendingControlParen = false;
      continue;
    }
    if (ch === '/' && i + 1 < len) {
      const next = code[i + 1]!;
      if (next === '/') {
        const start = i;
        i += 2;
        while (i < len && code[i] !== '\n' && code[i] !== '\r') i += 1;
        parts.push(' '.repeat(i - start));
        continue;
      }
      if (next === '*') {
        const close = code.indexOf('*/', i + 2);
        const end = close === -1 ? len : close + 2;
        parts.push(code.slice(i, end).replace(/[^\r\n]/g, ' '));
        i = end;
        continue;
      }
      if (expectRegex) {
        const start = i;
        i += 1;
        let inClass = false;
        while (i < len) {
          const c = code[i]!;
          if (c === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          i += 1;
          if (!inClass && c === '/') break;
          if (c === '\n' || c === '\r') break;
        }
        parts.push(code.slice(start, i));
        expectRegex = false;
        pendingControlParen = false;
        continue;
      }
    }
    if (isIdentChar(code.charCodeAt(i))) {
      const start = i;
      while (i < len && isIdentChar(code.charCodeAt(i))) i += 1;
      const word = code.slice(start, i);
      parts.push(word);
      expectRegex = REGEX_PRECEDING_KEYWORDS.has(word);
      pendingControlParen = CONTROL_PAREN_KEYWORDS.has(word);
      continue;
    }
    parts.push(ch);
    if (ch === '(') {
      parenAfterControl.push(pendingControlParen);
      pendingControlParen = false;
      expectRegex = true;
    } else if (ch === ')') {
      const wasControl = parenAfterControl.pop() ?? false;
      pendingControlParen = false;
      expectRegex = wasControl;
    } else if (!/\s/.test(ch)) {
      pendingControlParen = false;
      expectRegex = '=,[:;{!&|?+-*%^~<>'.includes(ch);
    }
    i += 1;
  }
  return parts.join('');
}

/**
 * Extracts explicit `data-file-id`, `data-item-id`, embedded `/api/files/<id>/content` media/image
 * attributes (`src`, `poster`, `data-mo-poster`, `data-pharos-poster`, `data-impulse-poster`),
 * embedded executable-script media URL literals (e.g. Impulse `DATA.audioSrc` & `DATA.assets`),
 * and declarative `data-pharos-motion` file references while ignoring comments, `<style>`,
 * `<pre>`, `<code>`, `<textarea>`, `<template>`, and Pharos bridge/runtime scripts.
 */
export function extractReportReferences(html: string): ExtractedReportReferences {
  const motionFileIds = extractDeclarativeMotionFileIds(html);
  const fileIds: string[] = [];
  const itemIds: string[] = [];
  const seenFiles = new Set<string>();
  const seenItems = new Set<string>();

  const addFile = (val: string) => {
    if (!val || seenFiles.has(val)) return;
    seenFiles.add(val);
    fileIds.push(val);
  };

  const collectInTag = (tag: string, re: RegExp, target: string[], seen: Set<string>) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tag)) !== null) {
      const val = (m[1] ?? m[2] ?? '').trim();
      if (!val || seen.has(val)) continue;
      seen.add(val);
      target.push(val);
    }
  };

  REF_SEGMENT_RE.lastIndex = 0;
  let segMatch: RegExpExecArray | null;
  while ((segMatch = REF_SEGMENT_RE.exec(html)) !== null) {
    const seg = segMatch[0];
    if (seg.startsWith('<!--') || segMatch[3] !== undefined) continue;
    if (segMatch[1] !== undefined || segMatch[2] !== undefined) {
      const attrs = segMatch[1] ?? '';
      const body = segMatch[2] ?? '';
      if (
        /data-pharos-(?:bridge|media-runtime)\s*=\s*["']?1["']?/i.test(attrs) ||
        NON_EXEC_SCRIPT_TYPE_RE.test(attrs) ||
        !body.includes('/api/files/')
      ) {
        continue;
      }
      const codeWithoutComments = stripJsCommentsPreservingStrings(body);
      if (!codeWithoutComments.includes('/api/files/')) continue;
      SCRIPT_MEDIA_LITERAL_RE.lastIndex = 0;
      let lm: RegExpExecArray | null;
      while ((lm = SCRIPT_MEDIA_LITERAL_RE.exec(codeWithoutComments)) !== null) {
        const fid = extractFileIdFromMediaUrl(lm[1] ?? lm[2] ?? '');
        if (fid) addFile(fid);
      }
      continue;
    }
    collectInTag(seg, DATA_FILE_ID_RE, fileIds, seenFiles);
    collectInTag(seg, DATA_ITEM_ID_RE, itemIds, seenItems);
    if (seg.includes('/api/files/')) {
      MEDIA_FILE_URL_ATTR_RE.lastIndex = 0;
      let mediaMatch: RegExpExecArray | null;
      while ((mediaMatch = MEDIA_FILE_URL_ATTR_RE.exec(seg)) !== null) {
        const rawUrl = (mediaMatch[1] ?? mediaMatch[2] ?? '').trim();
        const fid = extractFileIdFromMediaUrl(rawUrl);
        if (fid) addFile(fid);
      }
    }
  }

  for (const fid of motionFileIds) addFile(fid);

  return { fileIds, itemIds };
}

function uniqueById<T extends { id: string }>(entries: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

function emptyConnections(target: ConnectionTarget): EntityConnections {
  return {
    target,
    projectId: null,
    stage: null,
    upstreamTasks: [],
    downstreamTasks: [],
    tasks: [],
    reports: [],
    decisions: [],
    files: [],
    totalCount: 0,
  };
}

function resolveSingleStage(
  stageIds: readonly (string | undefined)[],
  stageById: ReadonlyMap<string, Stage>,
): Stage | null {
  const unique = new Set<string>();
  for (const id of stageIds) {
    if (id && stageById.has(id)) unique.add(id);
  }
  if (unique.size !== 1) return null;
  const onlyId = [...unique][0]!;
  return stageById.get(onlyId) ?? null;
}

/**
 * Computes the unified bidirectional connection graph for any task, report, decision, or file
 * so every Pharos surface (Roadmap, Report Reader, Decision panel, File preview, Task details)
 * agrees on what connects to what.
 */
export function computeConnections(
  input: ConnectionInput,
  target: ConnectionTarget,
  options?: ComputeConnectionsOptions,
): EntityConnections {
  const includeArchived = options?.includeArchived ?? false;

  const taskTarget =
    target.kind === 'task' ? input.items.find((i) => i.id === target.id) : undefined;
  const reportTarget =
    target.kind === 'report' ? input.documents.find((d) => d.id === target.id) : undefined;
  const decisionTarget =
    target.kind === 'decision' ? input.decisions.find((d) => d.id === target.id) : undefined;
  const fileTarget =
    target.kind === 'file' ? input.files.find((f) => f.id === target.id) : undefined;

  const projectId =
    taskTarget?.projectId ??
    reportTarget?.projectId ??
    decisionTarget?.projectId ??
    fileTarget?.projectId ??
    null;

  if (!projectId) return emptyConnections(target);

  const projectStages = input.stages.filter((s) => s.projectId === projectId);
  const stageById = new Map(projectStages.map((s) => [s.id, s]));

  const visibleItems = input.items.filter(
    (i) => i.projectId === projectId && (includeArchived || !i.archivedAt),
  );
  const itemById = new Map(visibleItems.map((i) => [i.id, i]));

  const visibleDocs = input.documents.filter(
    (d) => d.projectId === projectId && (includeArchived || !d.archivedAt),
  );
  const docById = new Map(visibleDocs.map((d) => [d.id, d]));

  const projectDecisions = input.decisions.filter((d) => d.projectId === projectId);
  const projectFiles = input.files.filter((f) => f.projectId === projectId);
  const fileById = new Map(projectFiles.map((f) => [f.id, f]));

  const pickFiles = (ids: readonly string[]): AttachedFile[] =>
    uniqueById(ids.map((id) => fileById.get(id)).filter((f): f is AttachedFile => Boolean(f)));

  let stage: Stage | null = null;
  let upstreamTasks: Item[] = [];
  let downstreamTasks: Item[] = [];
  let tasks: Item[] = [];
  let reports: PharosDocument[] = [];
  let decisions: Decision[] = [];
  let files: AttachedFile[] = [];

  if (taskTarget) {
    stage = taskTarget.stageId ? (stageById.get(taskTarget.stageId) ?? null) : null;
    upstreamTasks = uniqueById(
      (taskTarget.dependsOnItemIds ?? [])
        .filter((id) => id !== taskTarget.id)
        .map((id) => itemById.get(id))
        .filter((i): i is Item => Boolean(i)),
    );
    downstreamTasks = uniqueById(
      visibleItems.filter(
        (i) => i.id !== taskTarget.id && (i.dependsOnItemIds ?? []).includes(taskTarget.id),
      ),
    );
    const relatedDocIds = new Set(taskTarget.relatedDocumentIds ?? []);
    reports = uniqueById(
      (taskTarget.relatedDocumentIds ?? [])
        .map((id) => docById.get(id))
        .filter((d): d is PharosDocument => Boolean(d)),
    );
    decisions = uniqueById(
      projectDecisions.filter((d) => Boolean(d.documentId && relatedDocIds.has(d.documentId))),
    );
    files = pickFiles(taskTarget.evidenceFileIds ?? []);
  } else if (reportTarget) {
    tasks = uniqueById(
      visibleItems.filter((i) => (i.relatedDocumentIds ?? []).includes(reportTarget.id)),
    );
    decisions = uniqueById(projectDecisions.filter((d) => d.documentId === reportTarget.id));
    files = pickFiles([
      ...(reportTarget.sourceFileIds ?? []),
      ...decisions.flatMap((d) => d.sourceFileIds ?? []),
    ]);
    stage = resolveSingleStage(
      [...tasks.map((t) => t.stageId), ...decisions.map((d) => d.stageId)],
      stageById,
    );
  } else if (decisionTarget) {
    const linkedReport = decisionTarget.documentId
      ? docById.get(decisionTarget.documentId)
      : undefined;
    reports = linkedReport ? [linkedReport] : [];
    tasks = decisionTarget.documentId
      ? uniqueById(
          visibleItems.filter((i) =>
            (i.relatedDocumentIds ?? []).includes(decisionTarget.documentId!),
          ),
        )
      : [];
    files = pickFiles([
      ...(decisionTarget.sourceFileIds ?? []),
      ...(linkedReport?.sourceFileIds ?? []),
    ]);
    stage =
      (decisionTarget.stageId ? stageById.get(decisionTarget.stageId) : undefined) ??
      resolveSingleStage(
        tasks.map((t) => t.stageId),
        stageById,
      );
  } else if (fileTarget) {
    reports = uniqueById(
      visibleDocs.filter((d) => (d.sourceFileIds ?? []).includes(fileTarget.id)),
    );
    tasks = uniqueById(
      visibleItems.filter((i) => (i.evidenceFileIds ?? []).includes(fileTarget.id)),
    );
    decisions = uniqueById(
      projectDecisions.filter((d) => (d.sourceFileIds ?? []).includes(fileTarget.id)),
    );
    stage = resolveSingleStage(
      [...tasks.map((t) => t.stageId), ...decisions.map((d) => d.stageId)],
      stageById,
    );
  }

  const totalCount =
    upstreamTasks.length +
    downstreamTasks.length +
    tasks.length +
    reports.length +
    decisions.length +
    files.length;

  return {
    target,
    projectId,
    stage,
    upstreamTasks,
    downstreamTasks,
    tasks,
    reports,
    decisions,
    files,
    totalCount,
  };
}
