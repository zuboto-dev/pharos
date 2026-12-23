import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { ReadDocumentInput } from '@pharos/schema';
import {
  extractReportSections,
  findPageEnd,
  renderSection,
  splitMarkdownSections,
  type SavedFieldValues,
  type TextSection,
} from './document-text.js';
import { PharosStoreError, type PharosStorePort } from './store-interface.js';

/** About 3,000 tokens of English: enough for most reports without flooding an agent's context. */
export const DEFAULT_READ_CHARS = 12_000;
/** Larger text files are refused before their bytes are loaded. */
export const MAX_READ_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LISTED_SECTIONS = 60;
/** Titles are repeated outside the paged text, so long ones are cut to keep responses small. */
const MAX_LISTED_TITLE_CHARS = 120;
const MAX_META_TEXT_CHARS = 600;
const MAX_LISTED_SOURCES = 20;
const MAX_SOURCE_ID_CHARS = 2_000;

export type ReadDocumentStore = Pick<
  PharosStorePort,
  | 'getDocument'
  | 'getDocumentHtml'
  | 'getWorkspace'
  | 'getStoredFileContent'
  | 'getStoredFileDescriptor'
>;

export interface ReadDocumentResult {
  /** Small JSON-safe header: identity, size, position and, when useful, an outline. */
  meta: Record<string, unknown>;
  /** The page of readable text. */
  text: string;
}

interface LoadedSource {
  meta: Record<string, unknown>;
  /** Shown on the first page only. */
  intro: Record<string, unknown>;
  sections: TextSection[];
}

interface Cursor {
  /** 1-based section number, or 0 for the whole document. */
  section: number;
  offset: number;
  hash: string;
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function encodeCursor(cursor: Cursor): string {
  return `${cursor.section}.${cursor.offset}.${cursor.hash}`;
}

function decodeCursor(raw: string): Cursor {
  const match = /^(\d{1,6})\.(\d{1,10})\.([0-9a-f]{12})$/.exec(raw);
  if (!match) {
    throw new PharosStoreError('Invalid cursor. Pass nextCursor exactly as it was returned.', 400);
  }
  return { section: Number(match[1]), offset: Number(match[2]), hash: match[3]! };
}

/** The header is sent on top of the paged text, so every free-text value in it is cut short. */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, findPageEnd(text, 0, max))}…` : text;
}

/** IDs are useless when cut, so a long list ends early instead; the full count is still sent. */
function listSources(ids: string[]): Record<string, unknown> {
  const shown: string[] = [];
  let left = MAX_SOURCE_ID_CHARS;
  for (const id of ids.slice(0, MAX_LISTED_SOURCES)) {
    left -= id.length;
    if (left < 0) break;
    shown.push(id);
  }
  return {
    ...(shown.length > 0 ? { sourceFileIds: shown } : {}),
    ...(shown.length < ids.length ? { sourceFileCount: ids.length } : {}),
  };
}

async function loadReport(store: ReadDocumentStore, documentId: string): Promise<LoadedSource> {
  // Adapters without getDocument still have the record (archive state, saved answers) in the workspace.
  const doc = store.getDocument
    ? await store.getDocument(documentId)
    : (await store.getWorkspace({ slim: true, includeMeta: false })).documents.find(
        (d) => d.id === documentId,
      );
  if (!doc) throw new PharosStoreError(`Document not found: ${documentId}`, 404);
  if (doc.archivedAt) {
    throw new PharosStoreError(
      `"${doc.title}" is archived. The owner can restore it in Pharos.`,
      404,
    );
  }
  const fields = (doc.fieldValues ?? {}) as SavedFieldValues;
  return {
    meta: {
      documentId: doc.id,
      title: clip(doc.title, MAX_LISTED_TITLE_CHARS),
      kind: doc.kind,
      updatedAt: doc.updatedAt,
      ...(doc.supersededBy ? { supersededBy: doc.supersededBy } : {}),
    },
    intro: {
      projectId: doc.projectId,
      certainty: doc.certainty,
      takeaway: clip(doc.takeaway, MAX_META_TEXT_CHARS),
      ...listSources(doc.sourceFileIds),
    },
    sections: extractReportSections(
      doc.html || (await store.getDocumentHtml(documentId)).html,
      fields,
    ),
  };
}

function assertReadableSize(name: string, bytes: number): void {
  if (bytes > MAX_READ_FILE_BYTES) {
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    throw new PharosStoreError(`"${name}" is ${mb} MB. Text files up to 5 MB can be read.`, 413);
  }
}

function decodeTextFile(name: string, mimeType: string, buffer: Buffer): string {
  const media = /^(?:image|audio|video|font)\/|^application\/(?:pdf|zip)\b/i.test(mimeType);
  if (!(media && !/svg/i.test(mimeType)) && !buffer.includes(0)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      // Not UTF-8 text: report it below.
    }
  }
  throw new PharosStoreError(
    `"${name}" (${mimeType}) is not a text file, so it cannot be read here. Only UTF-8 text can.`,
    415,
  );
}

async function loadFile(store: ReadDocumentStore, fileId: string): Promise<LoadedSource> {
  if (store.getStoredFileDescriptor) {
    const desc = await store.getStoredFileDescriptor(fileId);
    assertReadableSize(desc.file.name, desc.sizeBytes);
  }
  const { file, mimeType, rawMimeType, buffer } = await store.getStoredFileContent(fileId);
  assertReadableSize(file.name, buffer.byteLength);
  const text = decodeTextFile(file.name, mimeType, buffer).replace(/\r\n?/g, '\n');
  const ext = extname(file.name).toLowerCase();
  const isHtml = /^text\/html\b/i.test(rawMimeType ?? '') || ext === '.html' || ext === '.htm';
  const isMarkdown = ext === '.md' || ext === '.markdown' || /^text\/markdown\b/i.test(mimeType);
  return {
    meta: {
      fileId: file.id,
      name: clip(file.name, MAX_LISTED_TITLE_CHARS),
      updatedAt: file.updatedAt,
    },
    intro: { projectId: file.projectId, summary: clip(file.summary, MAX_META_TEXT_CHARS) },
    sections: isHtml
      ? extractReportSections(text)
      : isMarkdown
        ? splitMarkdownSections(text)
        : [{ title: null, text }],
  };
}

function sectionName(section: TextSection): string {
  return section.title ?? '(untitled)';
}

function sectionLabel(section: TextSection): string {
  return clip(sectionName(section), MAX_LISTED_TITLE_CHARS);
}

function listSections(sections: TextSection[]): string {
  const shown = sections
    .slice(0, MAX_LISTED_SECTIONS)
    .map((s, i) => `${i + 1}. ${sectionLabel(s)}`);
  const more = sections.length - shown.length;
  return `${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
}

/** Outline number, then exact title, then a partial title that matches one section only. */
function resolveSection(sections: TextSection[], query: string): number {
  const wanted = query.trim().toLowerCase();
  // The outline shows these numbers, so a section titled "1" must not take over number 1.
  if (/^\d{1,6}$/.test(wanted) && Number(wanted) >= 1 && Number(wanted) <= sections.length) {
    return Number(wanted);
  }
  const names = sections.map((s) => sectionName(s).toLowerCase());
  // The viewer joins a number badge to its title ("1Costs"), so spaces do not decide a match.
  const bare = (t: string) => t.replace(/\s+/g, '');
  const same = names.flatMap((n, i) => (n === wanted ? [i + 1] : []));
  const exact =
    same.length > 0 ? same : names.flatMap((n, i) => (bare(n) === bare(wanted) ? [i + 1] : []));
  if (exact.length === 1) return exact[0]!;
  const matches =
    exact.length > 1 ? exact : names.flatMap((n, i) => (n.includes(wanted) ? [i + 1] : []));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new PharosStoreError(
      `Section "${query}" matches numbers ${matches.slice(0, 20).join(', ')}. Pass one number instead.`,
      400,
    );
  }
  throw new PharosStoreError(`No section "${query}". Sections: ${listSections(sections)}`, 404);
}

/**
 * Reads one page of a report or stored text file. Transport-free, and never marks the document
 * as viewed: the owner's read state belongs to the owner.
 */
export async function readDocument(
  store: ReadDocumentStore,
  input: ReadDocumentInput,
): Promise<ReadDocumentResult> {
  const cursor = input.cursor !== undefined ? decodeCursor(input.cursor) : null;
  const source = input.documentId
    ? await loadReport(store, input.documentId)
    : await loadFile(store, input.fileId!);
  const { sections } = source;

  const changed = () =>
    new PharosStoreError(
      'The content changed since the last page. Read it again without a cursor.',
      409,
    );
  const sectionNo =
    cursor?.section ?? (input.section !== undefined ? resolveSection(sections, input.section) : 0);
  if (sectionNo > sections.length) throw changed();

  const full =
    sectionNo > 0
      ? renderSection(sections[sectionNo - 1]!)
      : sections.map(renderSection).filter(Boolean).join('\n\n');
  const hash = hashText(full);
  if (cursor && (cursor.hash !== hash || cursor.offset >= full.length)) throw changed();

  const start = cursor?.offset ?? 0;
  const end = findPageEnd(full, start, input.maxChars ?? DEFAULT_READ_CHARS);
  const partial = end < full.length;
  const outline =
    partial && !cursor && sectionNo === 0 && sections.length > 1
      ? {
          outline: sections
            .slice(0, MAX_LISTED_SECTIONS)
            .map((s, i) => `${i + 1}. ${sectionLabel(s)} (${renderSection(s).length})`),
          ...(sections.length > MAX_LISTED_SECTIONS ? { sectionCount: sections.length } : {}),
        }
      : {};

  return {
    meta: {
      ...source.meta,
      ...(cursor ? {} : source.intro),
      ...(sectionNo > 0
        ? { section: `${sectionNo}. ${sectionLabel(sections[sectionNo - 1]!)}` }
        : {}),
      totalChars: full.length,
      ...(partial || start > 0 ? { range: [start, end] } : {}),
      ...(partial ? { nextCursor: encodeCursor({ section: sectionNo, offset: end, hash }) } : {}),
      ...outline,
    },
    text: full.slice(start, end),
  };
}
