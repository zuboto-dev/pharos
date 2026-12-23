import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  createWriteStream,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { isReservedOwnerIdentity, isSpoofedOwnerLookalike } from './auth.js';
import {
  AnswerDecisionInputSchema,
  AskDecisionInputSchema,
  AttachFileInputSchema,
  CreateDocumentCommentInputSchema,
  CreateItemCommentInputSchema,
  CreateProjectInputSchema,
  CreateRequestInputSchema,
  DEFAULT_SEARCH_LIMIT,
  DeclineDecisionInputSchema,
  DeferDecisionInputSchema,
  areCommitShasEquivalent,
  DeploymentEnvironmentSchema,
  ListInboxInputSchema,
  MAX_DOCUMENT_FIELD_KEYS,
  PatchProjectDeploymentsInputSchema,
  PublishDocumentInputSchema,
  RenameSectionInputSchema,
  RenameTitleInputSchema,
  RenameTopicInputSchema,
  ReviewItemInputSchema,
  SEARCH_RESULT_KINDS,
  SearchWorkspaceInputSchema,
  SetArchivedInputSchema,
  ResolveTidySuggestionsInputSchema,
  UpdateDocumentPlacementInputSchema,
  ReorderSidebarInputSchema,
  ResolveCommentInputSchema,
  UpdateCommentInputSchema,
  UpdateDocumentFieldsInputSchema,
  UpdateDocumentMetadataInputSchema,
  UpdateFileLocationInputSchema,
  UpdateProjectAppearanceInputSchema,
  UpdateProjectInputSchema,
  UpdateProjectParentInputSchema,
  UpsertProgressInputSchema,
  WorkspaceDataSchema,
  canonicalizeReportHtmlForCompare,
  computeProjectFolders,
  computeProjectProgress,
  computeReportRevisionDiff,
  computeSubprojectRollup,
  evaluateItemReviewGate,
  extractBoardBlockFromHtml,
  extractReportReferences,
  extractReportSectionTitles,
  formatRecipientTargets,
  formatReportValidationError,
  normalizeProjectDeployments,
  findNextDeadline,
  hashReportHtml,
  inferFileLocationType,
  isRecipientForOwner,
  isRecipientOwnerOnly,
  isValidDocumentFieldKey,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  parseRecipientTargets,
  DEFAULT_UI_PREFERENCES,
  DEFAULT_WORKSPACE_REVIEW_MODE,
  mergeUiPreferences,
  parseStoredWorkspaceReviewMode,
  recoverStoredUiPreferences,
  UpdateUiPreferencesInputSchema,
  WorkspaceReviewModeSchema,
  agentMatchesClaimScope,
  agentMatchesIdentity,
  extractMentionTokens,
  isRecognizedAgentName,
  parseAgentIdentity,
  prepareStoredReportHtml,
  recipientIncludes,
  resolveMentions,
  validateAndLintReport,
  validateFileLocation,
  type AnswerDecisionInput,
  type AskDecisionInput,
  type AttachFileInput,
  type AttachedFile,
  type CreateDocumentCommentInput,
  type CreateItemCommentInput,
  type CreateProjectInput,
  type CreateRequestInput,
  type Decision,
  type DecisionActor,
  type DecisionComment,
  type DecisionOption,
  type DeclineDecisionInput,
  type DeferDecisionInput,
  type DeploymentStageKey,
  type DeploymentEnvironment,
  type DocumentComment,
  type DocumentDiffResponse,
  type DocumentFieldPrimitive,
  type DocumentFieldValuesInput,
  type DocumentFieldValuesMap,
  type DocumentRevisionsResponse,
  type DocumentRevisionSummary,
  type FileLocationType,
  type FilePreviewSection,
  type FileType,
  type FrictionEventInput,
  type FrictionEventRecord,
  type FrictionSummary,
  type Item,
  type ItemComment,
  type MentionGroup,
  type PharosDocument,
  type Project,
  type PublishDocumentInput,
  type RenameSectionInput,
  type RenameTitleInput,
  type RenameTopicInput,
  type SetArchivedInput,
  type ResolveTidySuggestionsInput,
  type TidySuggestion,
  type TidySuggestionInput,
  type UpdateDocumentPlacementInput,
  type ReorderSidebarInput,
  type ReportRequest,
  type ResolveCommentInput,
  type ReviewConfirmation,
  type ReviewItemInput,
  type ReviewPolicy,
  type UpdateCommentInput,
  type SearchResultKind,
  type SearchWorkspaceInput,
  type SearchWorkspaceResponse,
  type SidebarReorderEntry,
  type Stage,
  type SubprojectRollup,
  type UpdateDocumentFieldsInput,
  type UpdateDocumentMetadataInput,
  type UpdateFileLocationInput,
  type UpdateMentionGroupsInput,
  type UpdateProjectAppearanceInput,
  type UpdateProjectInput,
  type UpdateProjectParentInput,
  type UpdateUiPreferencesInput,
  type UpsertDeploymentEnvironmentInput,
  type UpsertProgressInput,
  type WorkspaceData,
  type WorkspaceDataInput,
  type WorkspaceReviewMode,
} from '@pharos/schema';
import {
  ensurePharosDirs,
  ensureSafeStorageParentDir,
  formatBytes,
  inferFileType,
  inferMimeType,
  openRegularFileReadOnlyNoFollow,
  parseImportRoots,
  resolvePharosPaths,
  resolveSafeImportSourcePath,
  resolveSafeStoragePath,
  sanitizeExplicitMimeType,
  sanitizeSegment,
  slugify,
  type PharosPaths,
} from './paths.js';
import { readMentionGroups, writeMentionGroups } from './mention-groups.js';
import {
  PharosStoreError,
  type AttachFileOptions,
  type CreatePasskeyInput,
  type DeleteFileResult,
  type DeletePasskeyResult,
  type DocumentRevisionHtmlResult,
  type DocumentTargetPrecondition,
  type ForceReleaseClaimOptions,
  type ForceReleaseClaimResult,
  type GetDocumentRevisionDiffOptions,
  type GetWorkspaceOptions,
  type InboxNoteRow,
  type ListInboxOptions,
  type MarkDocumentUnreadResult,
  type PasskeyRecord,
  type PharosStorePort,
  type ProjectSummaryRow,
  type PublishTargetInspection,
  type ReadyTaskRow,
  type ResolvedCommentResult,
  type UpdatedCommentResult,
  type ReviewItemResult,
  type ReviewTaskRow,
  type ResolveTidySuggestionsResult,
  type UpdateDocumentPlacementResult,
  type SetWorkspaceReviewModeResult,
  type StoredFileContent,
  type StoredFileDescriptor,
  type UiPreferencesResult,
  type UpdateUiPreferencesOptions,
  type UpdateUiPreferencesResult,
  type UpsertProjectDeploymentsOptions,
  type UpsertProjectDeploymentsResult,
  type WorkspaceReviewModeResult,
} from './store-interface.js';
import {
  DocumentTextCache,
  searchWorkspaceCorpus,
  type CachedDocumentText,
  type SearchableCorpus,
  type SearchableDecision,
  type SearchableDocument,
  type SearchableFile,
  type SearchableItem,
  type SearchableProject,
} from './search.js';
import { LocalFrictionLedger } from './friction-ledger.js';

export {
  PharosStoreError,
  type AttachFileOptions,
  type BackupInfo,
  type DeleteDocumentResult,
  type DeleteItemResult,
  type DeleteProjectResult,
  type DeleteSectionResult,
  type DocumentMeta,
  type DocumentRecord,
  type InboxDecisionRow,
  type InboxNoteRow,
  type InboxRequestRow,
  type InboxResult,
  type ListInboxOptions,
  type ListProjectsSummaryFilter,
  type MarkDocumentViewedResult,
  type MarkDocumentUnreadResult,
  type MarkProjectViewedResult,
  type MaybePromise,
  type PharosStorePort,
  type ProjectParentSummary,
  type ProjectSnapshot,
  type ProjectSnapshotDocument,
  type ProjectSnapshotFile,
  type ProjectSummaryRow,
  type PublishDocumentResult,
  type ReadyTaskRow,
  type RenamedEntityResult,
  type RenameSectionResult,
  type RenameTopicResult,
  type ReorderSidebarResult,
  type ResolvedCommentResult,
  type UpdatedCommentResult,
  type SetArchivedResult,
  type ResolveTidySuggestionsResult,
  type UpdateDocumentPlacementResult,
  type SetWorkspaceReviewModeResult,
  type StorageHealthSummary,
  type StoredFileContent,
  type UiPreferencesResult,
  type UpdateUiPreferencesOptions,
  type UpdateUiPreferencesResult,
  type UpdateDocumentFieldsResult,
  type UpsertProgressResult,
  type UpsertProjectDeploymentsOptions,
  type UpsertProjectDeploymentsResult,
  type WorkspaceReviewModeResult,
} from './store-interface.js';

const MAX_ATTACH_FILE_BYTES = 25 * 1024 * 1024; // 25 MB cap for in-memory base64/text MCP payloads
const MAX_STREAM_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB cap for streamed binary uploads & local file copies

function writeBufferAtomicallyToStorage(filesDir: string, storageKey: string, buf: Buffer): void {
  const destAbs = ensureSafeStorageParentDir(filesDir, storageKey);
  const tmpPath = `${destAbs}.tmp-${randomBytes(8).toString('hex')}`;
  try {
    writeFileSync(tmpPath, buf, { flag: 'wx', mode: 0o600 });
    const verifiedDest = resolveSafeStoragePath(filesDir, storageKey);
    renameSync(tmpPath, verifiedDest);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temp cleanup failure
    }
    throw err;
  }
}

function copyFileSafelyToStorage(
  filesDir: string,
  storageKey: string,
  canonicalSourcePath: string,
  displaySourcePath: string,
  maxBytes: number,
): number {
  const destAbs = ensureSafeStorageParentDir(filesDir, storageKey);
  const tmpPath = `${destAbs}.tmp-${randomBytes(8).toString('hex')}`;
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const nonBlock = fsConstants.O_NONBLOCK ?? 0;

  let srcFd: number | null = null;
  let dstFd: number | null = null;
  try {
    try {
      srcFd = openSync(canonicalSourcePath, fsConstants.O_RDONLY | noFollow | nonBlock);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        throw new PharosStoreError(
          `Source file not found on the Pharos server host: ${displaySourcePath}. If Pharos is running on a remote host or container, pass contentBase64 or contentText to upload a stored copy instead of sourcePath, or register a Source Map pointer using location and locationType.`,
          404,
        );
      }
      if (code === 'ELOOP') {
        throw new PharosStoreError(
          `Refusing to follow symlink at source path: ${displaySourcePath}`,
          403,
        );
      }
      throw err;
    }

    const st = fstatSync(srcFd);
    if (!st.isFile()) {
      throw new PharosStoreError(`Source path is not a regular file: ${displaySourcePath}`, 400);
    }
    if (st.size > maxBytes) {
      throw new PharosStoreError(`File exceeds ${formatBytes(maxBytes)} limit`, 413);
    }

    dstFd = openSync(
      tmpPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );

    const chunk = Buffer.allocUnsafe(64 * 1024);
    let totalBytes = 0;
    while (true) {
      const bytesRead = readSync(srcFd, chunk, 0, chunk.byteLength, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new PharosStoreError(`File exceeds ${formatBytes(maxBytes)} limit`, 413);
      }
      let written = 0;
      while (written < bytesRead) {
        written += writeSync(dstFd, chunk, written, bytesRead - written);
      }
    }

    closeSync(dstFd);
    dstFd = null;
    closeSync(srcFd);
    srcFd = null;

    const verifiedDest = resolveSafeStoragePath(filesDir, storageKey);
    renameSync(tmpPath, verifiedDest);
    return totalBytes;
  } catch (err) {
    if (dstFd !== null) {
      try {
        closeSync(dstFd);
      } catch {
        // Ignore close error
      }
    }
    if (srcFd !== null) {
      try {
        closeSync(srcFd);
      } catch {
        // Ignore close error
      }
    }
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temp cleanup failure
    }
    throw err;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayDateIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function makeId(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString('hex')}`;
}

// Compare whole labels, leaving punctuation and word order intact. Only match
// regular plurals in either direction, never arbitrary prefixes or substrings.
function normalizedTopic(label: string): string {
  return label.toLowerCase().replace(/\s+/g, '');
}

function pluralTopic(label: string): string {
  if (/[^aeiou]y$/.test(label)) return label.slice(0, -1) + 'ies';
  return label + (/(?:s|x|z|ch|sh)$/.test(label) ? 'es' : 's');
}

/**
 * Computes a canonical edit-state fingerprint over a document's content and metadata
 * (intentionally excluding owner read-state `last_viewed_at` / `last_viewed_revision`
 * so simply opening a report never invalidates an in-flight staged upload).
 */
function computeDocumentStateFingerprint(row: PublishTargetRow): string {
  const htmlSha = createHash('sha256').update(row.html, 'utf8').digest('hex');
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.id,
        row.project_id,
        row.folder,
        row.parent_document_id,
        row.sort_order,
        row.superseded_by,
        row.title,
        row.kind,
        row.summary,
        row.takeaway,
        row.certainty,
        row.pinned,
        row.archived_at ?? null,
        row.revision_number ?? 1,
        row.updated_at,
        row.last_content_updated_at ?? null,
        row.sources_json,
        htmlSha,
      ]),
    )
    .digest('hex');
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Names once each, in the order given, blanks dropped. */
function uniqueNames(names: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** The saved reviewer list; a row from before the list keeps its one reviewer. */
function parseReviewers(json: string | null, legacy: string | null): string[] {
  const list = safeJsonParse<unknown>(json, null);
  if (Array.isArray(list)) {
    return uniqueNames(list.filter((n): n is string => typeof n === 'string'));
  }
  return legacy ? [legacy] : [];
}

function parseReviewPolicy(raw: string | null | undefined): ReviewPolicy | undefined {
  return raw === 'all' || raw === 'any' ? raw : undefined;
}

function parseReviewConfirmations(
  json: string | null | undefined,
  reviewers: readonly string[],
): ReviewConfirmation[] {
  if (!json || reviewers.length === 0) return [];
  const rawList = safeJsonParse<unknown>(json, null);
  if (!Array.isArray(rawList)) return [];
  const parsed: ReviewConfirmation[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const reviewer = typeof rec.reviewer === 'string' ? rec.reviewer.trim() : '';
    const confirmedAt = typeof rec.confirmedAt === 'string' ? rec.confirmedAt.trim() : '';
    const note = typeof rec.note === 'string' && rec.note.trim() ? rec.note.trim() : undefined;
    if (!reviewer || !confirmedAt) continue;
    parsed.push({ reviewer, confirmedAt, ...(note ? { note } : {}) });
  }
  return evaluateItemReviewGate({ reviewers, reviewConfirmations: parsed }).confirmations;
}

/**
 * Server-only metadata kept beside each stored review confirmation in `review_confirmations_json`:
 * the Edge-verified grant that confirmed (when any) and the task spec version it confirmed.
 * Public reads (`parseReviewConfirmations`) drop these fields.
 */
interface ReviewConfirmationMeta {
  grantId?: string;
  specVersion?: number;
}

function parseReviewConfirmationMeta(
  json: string | null | undefined,
): Map<string, ReviewConfirmationMeta> {
  const meta = new Map<string, ReviewConfirmationMeta>();
  if (!json) return meta;
  const rawList = safeJsonParse<unknown>(json, null);
  if (!Array.isArray(rawList)) return meta;
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const reviewer = typeof rec.reviewer === 'string' ? rec.reviewer.trim().toLowerCase() : '';
    if (!reviewer) continue;
    const grantId = typeof rec.grantId === 'string' && rec.grantId ? rec.grantId : undefined;
    const specVersion =
      typeof rec.specVersion === 'number' && Number.isSafeInteger(rec.specVersion)
        ? rec.specVersion
        : undefined;
    meta.set(reviewer, {
      ...(grantId ? { grantId } : {}),
      ...(specVersion !== undefined ? { specVersion } : {}),
    });
  }
  return meta;
}

/** Confirmations without a recorded version predate revision binding and count as version 1. */
function confirmationSpecVersion(meta: ReviewConfirmationMeta | undefined): number {
  return meta?.specVersion ?? 1;
}

function serializeReviewConfirmations(
  confirmations: readonly ReviewConfirmation[],
  meta: ReadonlyMap<string, ReviewConfirmationMeta>,
): string | null {
  if (confirmations.length === 0) return null;
  return JSON.stringify(
    confirmations.map((c) => ({ ...c, ...meta.get(c.reviewer.trim().toLowerCase()) })),
  );
}

function normalizeSpecVersion(raw: unknown): number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1 ? raw : 1;
}

type ProgressItem = NonNullable<UpsertProgressInput['items']>[number];

/** Validate against the locked row first. Only a displaced agent assignment needs an audit note. */
function resolveItemAssignment(
  itemId: string,
  prevItem: RawItemRow | undefined,
  { claim, assignee }: ProgressItem,
): { assignee: string | null; takeoverFrom?: string } {
  const stored = prevItem?.assignee ?? null;
  if (!claim) {
    // A separate update must not clear a human assignment before a later claim.
    if (
      stored?.trim() &&
      assignee !== undefined &&
      (assignee === null || assignee.trim().toLowerCase() !== stored.trim().toLowerCase()) &&
      !isRecognizedAgentName(stored)
    ) {
      throw new PharosStoreError(
        `Cannot change the assignee of item "${itemId}" via upsert_progress. It is assigned to "${stored}".`,
        409,
        'ASSIGNEE_MISMATCH',
      );
    }
    return { assignee: assignee !== undefined ? assignee : stored };
  }

  if (prevItem?.status === 'done' || prevItem?.status === 'blocked') {
    throw new PharosStoreError(
      `Cannot claim item "${itemId}" while its status is "${prevItem.status}".`,
      409,
      'CLAIM_CONFLICT',
    );
  }
  if (prevItem?.claimed_by && prevItem.claimed_by !== claim.agent) {
    throw new PharosStoreError(
      `Item "${itemId}" is already claimed by ${prevItem.claimed_by} since ${prevItem.claimed_at ?? 'unknown time'}`,
      409,
      'CLAIM_CONFLICT',
    );
  }

  const mismatch = (assignee: string) =>
    new PharosStoreError(
      `Cannot claim item "${itemId}" as "${claim.agent}": assigned to "${assignee}".`,
      409,
      'ASSIGNEE_MISMATCH',
    );
  const displaced = stored && !agentMatchesClaimScope(stored, claim.agent);
  if (displaced && (claim.takeover !== true || !isRecognizedAgentName(stored))) {
    throw mismatch(stored);
  }
  // Also protect creates and newly supplied assignments. A client may echo the old route.
  if (assignee && assignee !== stored && !agentMatchesClaimScope(assignee, claim.agent)) {
    throw mismatch(assignee);
  }
  if (displaced) return { assignee: claim.agent, takeoverFrom: stored };
  // Repeating an explicit takeover with assignee: null must not clear the new assignment.
  return { assignee: claim.takeover ? (assignee ?? stored) : assignee === undefined ? stored : assignee };
}

function reviewGateBlocked(message: string): PharosStoreError {
  return new PharosStoreError(message, 409, 'REVIEW_GATE_BLOCKED');
}

/** `workspace_settings` row holding the owner's review policy; kept apart from `ui_preferences`. */
const WORKSPACE_REVIEW_MODE_KEY = 'workspace_review_mode';

export interface PharosStoreOptions {
  /**
   * `PHAROS_INITIAL_REVIEW_MODE`: review policy written once into a workspace that has no stored
   * review mode yet. Never overwrites a stored row. Empty or undefined means no seed.
   */
  initialReviewMode?: string | undefined;
}

/** Validates `PHAROS_INITIAL_REVIEW_MODE`: '' / undefined → none; 'solo' | 'strict' → that mode. */
export function parseInitialReviewMode(raw: string | undefined): WorkspaceReviewMode | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return undefined;
  const parsed = WorkspaceReviewModeSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new Error(
      `Invalid PHAROS_INITIAL_REVIEW_MODE "${trimmed}": expected "solo" or "strict".`,
    );
  }
  return parsed.data;
}

interface RawProjectRow {
  id: string;
  name: string;
  slug: string;
  category: string;
  summary: string;
  goal: string;
  status: string;
  accent: string;
  icon: string | null;
  parent_project_id: string | null;
  pinned: number;
  archived_at: string | null;
  sort_order: number;
  section_name: string | null;
  current_stage_id: string | null;
  deployments_json: string | null;
  is_sample: number;
  last_viewed_at: string | null;
  updated_at: string;
}

interface RawStageRow {
  id: string;
  project_id: string;
  title: string;
  sort_order: number;
  status: string;
  summary: string;
  target_date: string | null;
  version: string | null;
}

interface RawItemRow {
  id: string;
  project_id: string;
  stage_id: string | null;
  title: string;
  kind: string;
  status: string;
  due_date: string | null;
  summary: string;
  done_when: string | null;
  outcomes_json: string;
  depends_on_json: string;
  related_docs_json: string;
  evidence_json: string;
  claimed_by: string | null;
  claimed_at: string | null;
  assignee: string | null;
  reviewer: string | null;
  reviewers_json: string | null;
  review_policy?: string | null;
  review_confirmations_json?: string | null;
  /** Edge-verified grant of the most recent claim made with provenance (sticky across release). */
  claimed_by_grant_id?: string | null;
  /** Edge-verified grant of the most recent non-review upsert of this task. */
  last_mutated_by_grant_id?: string | null;
  /** Bumped whenever summary/doneWhen change or the task is reopened from done. */
  review_spec_version?: number | null;
  priority: string | null;
  created_by: string | null;
  created_at: string | null;
  started_at: string | null;
  done_at: string | null;
  archived_at?: string | null;
  updated_at: string;
}

interface RawItemCommentRow {
  id: string;
  item_id: string;
  author: string;
  recipient: string | null;
  body: string;
  requires_ack?: number | null;
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
  updated_at?: string | null;
}

const MAX_DOCUMENT_REVISIONS = 10;

interface RawDocumentRow {
  id: string;
  project_id: string;
  folder: string;
  parent_document_id: string | null;
  sort_order: number;
  superseded_by: string | null;
  title: string;
  kind: string;
  summary: string;
  takeaway: string;
  certainty: string;
  html: string;
  sources_json: string;
  warnings_json: string;
  comments_json: string;
  pinned: number;
  last_viewed_at: string | null;
  revision_number?: number | null;
  last_viewed_revision?: number | null;
  last_content_updated_at?: string | null;
  archived_at?: string | null;
  updated_at: string;
}

type PublishTargetRow = Omit<RawDocumentRow, 'warnings_json' | 'comments_json' | 'last_viewed_at'>;
type DocumentWikiRow = Pick<RawDocumentRow, 'parent_document_id' | 'sort_order' | 'superseded_by'>;

function mergeDocumentWikiFields(input: UpdateDocumentMetadataInput, existing?: DocumentWikiRow) {
  // Destructuring defaults apply only to omitted fields. Explicit null clears a link.
  const {
    parentDocumentId = existing?.parent_document_id ?? null,
    sortOrder = existing?.sort_order ?? 0,
    supersededBy = existing?.superseded_by ?? null,
  } = input;
  return { parentDocumentId, sortOrder: sortOrder ?? 0, supersededBy };
}

interface RawTidySuggestionRow {
  id: string;
  project_id: string;
  document_id: string | null;
  decision_id: string | null;
  reason: string;
  suggested_by: string;
  /** What the agent judged; when it differs from the current content, the suggestion is void. */
  target_version: string;
  created_at: string;
  status: 'open' | 'approved' | 'kept';
  resolved_at: string | null;
  resolution_id: string | null;
  undo_json: string | null;
}

interface TidyTarget {
  projectId: string;
  title: string;
  active: boolean;
  version: string;
}

/** What Undo needs to put a dismissed card back as it was. */
interface TidyUndo {
  updatedAt?: string;
  resolvedCommentIds?: string[];
}

interface RawDocumentRevisionRow {
  document_id: string;
  revision_number: number;
  title: string;
  summary: string;
  takeaway: string;
  html: string;
  html_hash: string;
  created_at: string;
}

interface RawDocumentFieldValueRow {
  document_id: string;
  key: string;
  value_json: string;
  updated_at: string;
  updated_by: string;
}

interface RawRequestRow {
  id: string;
  project_id: string;
  document_id: string | null;
  target_folder: string;
  prompt: string;
  kind: string;
  status: string;
  reference_files_json: string;
  result_document_id: string | null;
  created_at: string;
  updated_at: string;
}

interface RawDecisionRow {
  id: string;
  project_id: string;
  document_id: string | null;
  stage_id: string | null;
  title: string;
  context: string;
  options_json: string;
  recommendation: string | null;
  status: string;
  chosen_option: string | null;
  decided_by: string | null;
  owner_note: string | null;
  sources_json: string;
  due_date: string | null;
  comments_json?: string | null;
  updated_at: string;
}

interface RawFileRow {
  id: string;
  project_id: string;
  name: string;
  folder: string;
  file_type: string;
  mime_type: string | null;
  size_bytes: number | null;
  size_label: string;
  storage_key: string | null;
  location_type: string | null;
  location: string | null;
  certainty: string;
  summary: string;
  preview_sections_json: string;
  updated_at: string;
  generation?: string | null;
}

interface CachedDocumentMeta {
  updatedAt: string;
  htmlBytes: number;
  htmlHash: string;
  sectionTitles: string[];
  hasBoard: boolean;
  boardJson?: string;
}

const MAX_DOC_META_CACHE_ENTRIES = 5_000;

export class PharosStore implements PharosStorePort {
  readonly supportsAtomicMcpDecisionPolicy = true;
  readonly paths: PharosPaths;
  private readonly db: DatabaseSync;
  private readonly documentTextCache = new DocumentTextCache();
  private readonly documentMetaCache = new Map<string, CachedDocumentMeta>();
  private readonly instanceEpoch = randomBytes(8).toString('hex');
  private closed = false;

  private lastNoncePruneSec = 0;

  constructor(homeOverride?: string, options?: PharosStoreOptions) {
    const initialReviewMode = parseInitialReviewMode(options?.initialReviewMode);
    this.paths = resolvePharosPaths(homeOverride);
    ensurePharosDirs(this.paths);
    this.db = new DatabaseSync(this.paths.dbPath);
    this.initSchema();
    if (initialReviewMode) this.seedInitialReviewMode(initialReviewMode);
  }

  /**
   * Seeds `workspace_review_mode` only when no row exists yet. An owner-saved (or previously
   * seeded) row is never overwritten, so restarting with a different value changes nothing.
   */
  private seedInitialReviewMode(mode: WorkspaceReviewMode): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO workspace_settings (key, value_json, revision, updated_at)
         VALUES (?, ?, 1, ?)`,
      )
      .run(WORKSPACE_REVIEW_MODE_KEY, JSON.stringify({ reviewMode: mode }), nowIso());
  }

  /**
   * Atomically records a verified Edge provenance nonce. Returns false for a replay of a nonce
   * whose record has not expired. Expired rows are pruned at most every 30 seconds.
   */
  consumeProvenanceNonce(nonce: string, expiresAtSec: number, nowSec: number): boolean {
    const key = nonce.trim().toLowerCase();
    if (!key) return false;
    if (nowSec - this.lastNoncePruneSec >= 30 || nowSec < this.lastNoncePruneSec) {
      this.db.prepare('DELETE FROM provenance_nonces WHERE expires_at_sec < ?').run(nowSec);
      this.lastNoncePruneSec = nowSec;
    }
    // One statement: insert, or reclaim a row that expired but was not pruned yet.
    const result = this.db
      .prepare(
        `INSERT INTO provenance_nonces (nonce, expires_at_sec) VALUES (?, ?)
         ON CONFLICT(nonce) DO UPDATE SET expires_at_sec = excluded.expires_at_sec
         WHERE provenance_nonces.expires_at_sec < ?`,
      )
      .run(key, Math.trunc(expiresAtSec), nowSec);
    return Number(result.changes) === 1;
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        accent TEXT NOT NULL DEFAULT 'blue',
        icon TEXT,
        parent_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        section_name TEXT,
        current_stage_id TEXT,
        deployments_json TEXT,
        is_sample INTEGER NOT NULL DEFAULT 0,
        last_viewed_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        status TEXT NOT NULL,
        summary TEXT NOT NULL,
        target_date TEXT,
        version TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_stages_project ON stages(project_id, sort_order);

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        stage_id TEXT REFERENCES stages(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        due_date TEXT,
        summary TEXT NOT NULL,
        done_when TEXT,
        outcomes_json TEXT NOT NULL DEFAULT '[]',
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        related_docs_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '[]',
        claimed_by TEXT,
        claimed_at TEXT,
        assignee TEXT,
        reviewer TEXT,
        reviewers_json TEXT,
        review_policy TEXT,
        review_confirmations_json TEXT,
        priority TEXT,
        created_by TEXT,
        created_at TEXT,
        started_at TEXT,
        done_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_items_project ON items(project_id);

      CREATE TABLE IF NOT EXISTS item_comments (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        author TEXT NOT NULL,
        recipient TEXT,
        body TEXT NOT NULL,
        requires_ack INTEGER NOT NULL DEFAULT 0,
        resolved_at TEXT,
        resolved_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_item_comments_item ON item_comments(item_id, created_at);

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        folder TEXT NOT NULL,
        parent_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        superseded_by TEXT REFERENCES documents(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        takeaway TEXT NOT NULL,
        certainty TEXT NOT NULL DEFAULT 'sourced',
        html TEXT NOT NULL,
        sources_json TEXT NOT NULL DEFAULT '[]',
        warnings_json TEXT NOT NULL DEFAULT '[]',
        comments_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0,
        last_viewed_at TEXT,
        revision_number INTEGER NOT NULL DEFAULT 1,
        last_viewed_revision INTEGER,
        last_content_updated_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id, folder);

      CREATE TABLE IF NOT EXISTS document_revisions (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        revision_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        takeaway TEXT NOT NULL,
        html TEXT NOT NULL,
        html_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (document_id, revision_number)
      );
      CREATE INDEX IF NOT EXISTS idx_document_revisions_doc ON document_revisions(document_id, revision_number DESC);

      CREATE TABLE IF NOT EXISTS document_field_values (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        PRIMARY KEY (document_id, key)
      );
      CREATE INDEX IF NOT EXISTS idx_document_field_values_doc ON document_field_values(document_id);

      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        target_folder TEXT NOT NULL,
        prompt TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        reference_files_json TEXT NOT NULL DEFAULT '[]',
        result_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_requests_project ON requests(project_id, status);

      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        stage_id TEXT REFERENCES stages(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        context TEXT NOT NULL,
        options_json TEXT NOT NULL,
        recommendation TEXT,
        status TEXT NOT NULL,
        chosen_option TEXT,
        decided_by TEXT,
        owner_note TEXT,
        sources_json TEXT NOT NULL DEFAULT '[]',
        due_date TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_id, status);

      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        folder TEXT NOT NULL,
        file_type TEXT NOT NULL,
        mime_type TEXT,
        size_bytes INTEGER,
        size_label TEXT NOT NULL,
        storage_key TEXT,
        location_type TEXT,
        location TEXT,
        certainty TEXT NOT NULL DEFAULT 'confirmed',
        summary TEXT NOT NULL,
        preview_sections_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        generation TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id, folder);

      CREATE TABLE IF NOT EXISTS revoked_sessions (
        nonce TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_revoked_sessions_exp ON revoked_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS passkeys (
        id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        public_key_spki TEXT NOT NULL,
        cose_alg INTEGER NOT NULL,
        sign_count INTEGER NOT NULL DEFAULT 0,
        transports_json TEXT NOT NULL DEFAULT '[]',
        aaguid TEXT,
        backed_up INTEGER NOT NULL DEFAULT 0,
        owner_key_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_passkeys_cred ON passkeys(credential_id);

      CREATE TABLE IF NOT EXISTS workspace_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provenance_nonces (
        nonce TEXT PRIMARY KEY,
        expires_at_sec INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_provenance_nonces_expiry ON provenance_nonces(expires_at_sec);
    `);
    this.migrateSchema();
  }

  private migrateSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tidy_suggestions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
        decision_id TEXT REFERENCES decisions(id) ON DELETE CASCADE,
        reason TEXT NOT NULL,
        suggested_by TEXT NOT NULL,
        target_version TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        resolved_at TEXT,
        resolution_id TEXT,
        undo_json TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tidy_document ON tidy_suggestions(document_id) WHERE document_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tidy_decision ON tidy_suggestions(decision_id) WHERE decision_id IS NOT NULL;
    `);

    const ensureColumn = (table: string, column: string, definition: string) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === column)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };

    ensureColumn('projects', 'is_sample', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('projects', 'last_viewed_at', 'TEXT');
    ensureColumn('projects', 'icon', 'TEXT');
    ensureColumn(
      'projects',
      'parent_project_id',
      'TEXT REFERENCES projects(id) ON DELETE SET NULL',
    );
    ensureColumn('projects', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('projects', 'archived_at', 'TEXT');
    ensureColumn('projects', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('projects', 'section_name', 'TEXT');
    ensureColumn('projects', 'deployments_json', 'TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_projects_parent ON projects(parent_project_id)');
    ensureColumn('stages', 'version', 'TEXT');
    ensureColumn('items', 'done_when', 'TEXT');
    ensureColumn('items', 'claimed_by', 'TEXT');
    ensureColumn('items', 'claimed_at', 'TEXT');
    for (const col of [
      'assignee',
      'reviewer',
      'priority',
      'created_by',
      'created_at',
      'started_at',
      'done_at',
    ]) {
      ensureColumn('items', col, 'TEXT');
    }
    // One reviewer became a list: copy any older single reviewer into the list once
    ensureColumn('items', 'reviewers_json', 'TEXT');
    ensureColumn('items', 'review_policy', 'TEXT');
    ensureColumn('items', 'review_confirmations_json', 'TEXT');
    ensureColumn('items', 'claimed_by_grant_id', 'TEXT');
    ensureColumn('items', 'last_mutated_by_grant_id', 'TEXT');
    ensureColumn('items', 'review_spec_version', 'INTEGER NOT NULL DEFAULT 1');
    this.db.exec(
      `UPDATE items SET reviewers_json = json_array(reviewer)
       WHERE reviewers_json IS NULL AND reviewer IS NOT NULL AND reviewer <> ''`,
    );
    ensureColumn('item_comments', 'recipient', 'TEXT');
    ensureColumn('item_comments', 'requires_ack', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('item_comments', 'resolved_at', 'TEXT');
    ensureColumn('item_comments', 'resolved_by', 'TEXT');
    ensureColumn('item_comments', 'updated_at', 'TEXT');
    ensureColumn('documents', 'warnings_json', "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn('documents', 'comments_json', "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn('documents', 'last_viewed_at', 'TEXT');
    // Nullable references have an implicit NULL default, so SQLite can add the
    // foreign keys with enforcement enabled even on a populated documents table.
    ensureColumn(
      'documents',
      'parent_document_id',
      'TEXT REFERENCES documents(id) ON DELETE SET NULL',
    );
    ensureColumn('documents', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('documents', 'superseded_by', 'TEXT REFERENCES documents(id) ON DELETE SET NULL');
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS idx_documents_parent ON documents(project_id, parent_document_id)',
    );
    ensureColumn('decisions', 'decided_by', 'TEXT');
    ensureColumn('decisions', 'comments_json', "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn('files', 'location_type', 'TEXT');
    ensureColumn('files', 'location', 'TEXT');
    ensureColumn('files', 'generation', 'TEXT');
    // The owner can archive a report or a task: hidden by default, kept, and taken back
    ensureColumn('documents', 'archived_at', 'TEXT');
    ensureColumn('items', 'archived_at', 'TEXT');
    // Report revision tracking & last-viewed revision pointer
    ensureColumn('documents', 'revision_number', 'INTEGER NOT NULL DEFAULT 1');
    ensureColumn('documents', 'last_viewed_revision', 'INTEGER');
    ensureColumn('documents', 'last_content_updated_at', 'TEXT');
    ensureColumn('passkeys', 'owner_key_hash', "TEXT NOT NULL DEFAULT ''");
    ensureColumn('workspace_settings', 'revision', 'INTEGER NOT NULL DEFAULT 1');
    this.db.exec(`
      UPDATE documents
      SET last_content_updated_at = updated_at
      WHERE last_content_updated_at IS NULL
    `);
    this.db.exec(`
      UPDATE documents
      SET last_viewed_revision = revision_number
      WHERE last_viewed_at IS NOT NULL
        AND last_viewed_revision IS NULL
        AND last_viewed_at >= updated_at
    `);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.documentTextCache.clear();
      this.documentMetaCache.clear();
      this.frictionLedger?.close();
      this.frictionLedger = null;
      this.db.close();
    }
  }

  private frictionLedger: LocalFrictionLedger | null = null;

  private getFrictionLedger(): LocalFrictionLedger {
    if (this.closed) {
      throw new PharosStoreError('PharosStore is closed', 500);
    }
    if (!this.frictionLedger) {
      this.frictionLedger = new LocalFrictionLedger(join(this.paths.homeDir, 'friction.db'));
    }
    return this.frictionLedger;
  }

  recordFrictionEvent(rawInput: FrictionEventInput): FrictionEventRecord {
    return this.getFrictionLedger().record(rawInput);
  }

  getFrictionSummary(days = 7): FrictionSummary {
    return this.getFrictionLedger().summarize(days);
  }

  getDataVersion(): number {
    const row = this.db.prepare('PRAGMA data_version').get() as
      { data_version?: number } | undefined;
    return Number(row?.data_version ?? 0);
  }

  private withReadTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN DEFERRED');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }
  }

  private assertStageOwnedByProjectInTx(stageId: string, projectId: string): void {
    const row = this.db.prepare('SELECT project_id FROM stages WHERE id = ?').get(stageId) as
      | { project_id: string }
      | undefined;
    if (!row) {
      throw new PharosStoreError(`Stage not found: ${stageId}`, 404);
    }
    if (row.project_id !== projectId) {
      throw new PharosStoreError(`Stage "${stageId}" belongs to a different project`, 409);
    }
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }
  }

  // ── Row mappers ────────────────────────────────────────────────────────────

  private parseDeploymentsJson(raw: string | null | undefined): DeploymentEnvironment[] {
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const valid: DeploymentEnvironment[] = [];
      for (const entry of parsed) {
        const res = DeploymentEnvironmentSchema.safeParse(entry);
        if (res.success) valid.push(res.data);
      }
      return normalizeProjectDeployments(valid);
    } catch {
      return [];
    }
  }

  private mergeDeploymentsList(
    existing: readonly DeploymentEnvironment[],
    updates: readonly UpsertDeploymentEnvironmentInput[],
    now: string,
    defaultUpdatedBy?: string,
  ): DeploymentEnvironment[] {
    const byKey = new Map<DeploymentEnvironment['key'], DeploymentEnvironment>(
      existing.map((e) => [e.key, e]),
    );
    const pickOpt = (
      incoming: string | null | undefined,
      prev: string | undefined,
    ): string | undefined => {
      if (incoming === null) return undefined;
      if (incoming !== undefined) return incoming;
      return prev;
    };

    for (const u of updates) {
      const prev = byKey.get(u.key);
      const nextVersion = pickOpt(u.version, prev?.version);
      const nextCommit = pickOpt(u.commitSha, prev?.commitSha);
      const commitChanged =
        nextCommit !== undefined &&
        (!prev?.commitSha || !areCommitShasEquivalent(prev.commitSha, nextCommit));
      const versionChanged =
        (nextVersion !== undefined && nextVersion !== prev?.version) || commitChanged;
      const nextZone = pickOpt(u.zone, prev?.zone);
      const nextLabel = pickOpt(u.label, prev?.label);
      const nextBranch = pickOpt(u.branch, prev?.branch);
      const nextUrl = pickOpt(u.url, prev?.url);
      const nextHealthUrl = pickOpt(u.healthUrl, prev?.healthUrl);
      const nextNote = pickOpt(u.note, prev?.note);
      const nextProbeNote = pickOpt(u.probeNote, prev?.probeNote);
      const nextDeployedAt =
        u.deployedAt === null
          ? undefined
          : u.deployedAt !== undefined
            ? u.deployedAt
            : versionChanged
              ? now
              : prev?.deployedAt;
      const nextCheckedAt = pickOpt(u.checkedAt, prev?.checkedAt);
      const nextUpdatedBy = u.updatedBy ?? defaultUpdatedBy ?? prev?.updatedBy;

      // Guarantee strictly increasing per-key updatedAt even across same-millisecond writes so CAS guards never collide
      const prevMs = prev?.updatedAt ? Date.parse(prev.updatedAt) : Number.NaN;
      const nowMs = Date.parse(now);
      const nextUpdatedAt =
        !Number.isNaN(prevMs) && !Number.isNaN(nowMs) && nowMs <= prevMs
          ? new Date(prevMs + 1).toISOString()
          : now;

      const merged: DeploymentEnvironment = {
        key: u.key,
        ...(nextZone ? { zone: nextZone } : {}),
        ...(nextLabel ? { label: nextLabel } : {}),
        status: u.status ?? prev?.status ?? 'unknown',
        ...(nextVersion ? { version: nextVersion } : {}),
        ...(nextCommit ? { commitSha: nextCommit } : {}),
        ...(nextBranch ? { branch: nextBranch } : {}),
        ...(nextUrl ? { url: nextUrl } : {}),
        ...(nextHealthUrl ? { healthUrl: nextHealthUrl } : {}),
        ...(nextNote ? { note: nextNote } : {}),
        ...(nextProbeNote ? { probeNote: nextProbeNote } : {}),
        ...(nextUpdatedBy ? { updatedBy: nextUpdatedBy } : {}),
        ...(nextDeployedAt ? { deployedAt: nextDeployedAt } : {}),
        ...(nextCheckedAt ? { checkedAt: nextCheckedAt } : {}),
        updatedAt: nextUpdatedAt,
      };
      byKey.set(u.key, merged);
    }
    return normalizeProjectDeployments([...byKey.values()]);
  }

  private mapProject(row: RawProjectRow): Project {
    const deployments = this.parseDeploymentsJson(row.deployments_json);
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      category: row.category,
      summary: row.summary,
      goal: row.goal,
      status: row.status as Project['status'],
      accent: row.accent as Project['accent'],
      ...(row.icon ? { icon: row.icon } : {}),
      ...(row.parent_project_id ? { parentProjectId: row.parent_project_id } : {}),
      pinned: row.pinned === 1,
      ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
      sortOrder: Number(row.sort_order ?? 0),
      ...(row.section_name ? { sectionName: row.section_name } : {}),
      currentStageId: row.current_stage_id,
      ...(deployments.length > 0 ? { deployments } : {}),
      isSample: row.is_sample === 1,
      ...(row.last_viewed_at ? { lastViewedAt: row.last_viewed_at } : {}),
      updatedAt: row.updated_at,
    };
  }

  private mapStage(row: RawStageRow): Stage {
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      order: row.sort_order,
      status: row.status as Stage['status'],
      summary: row.summary,
      ...(row.target_date ? { targetDate: row.target_date } : {}),
      ...(row.version ? { version: row.version } : {}),
    };
  }

  private mapItemComment(row: RawItemCommentRow): ItemComment {
    return {
      id: row.id,
      itemId: row.item_id,
      author: row.author,
      ...(row.recipient ? { to: row.recipient } : {}),
      body: row.body,
      ...(row.requires_ack ? { requiresAck: true } : {}),
      ...(row.resolved_at ? { resolvedAt: row.resolved_at } : {}),
      ...(row.resolved_by ? { resolvedBy: row.resolved_by } : {}),
      createdAt: row.created_at,
      ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    };
  }

  private mapItem(row: RawItemRow, comments: ItemComment[] = []): Item {
    return {
      id: row.id,
      projectId: row.project_id,
      ...(row.stage_id ? { stageId: row.stage_id } : {}),
      title: row.title,
      kind: row.kind as Item['kind'],
      status: row.status as Item['status'],
      ...(row.due_date ? { dueDate: row.due_date } : {}),
      summary: row.summary,
      ...(row.done_when ? { doneWhen: row.done_when } : {}),
      outcomes: safeJsonParse<string[]>(row.outcomes_json, []),
      dependsOnItemIds: safeJsonParse<string[]>(row.depends_on_json, []),
      relatedDocumentIds: safeJsonParse<string[]>(row.related_docs_json, []),
      evidenceFileIds: safeJsonParse<string[]>(row.evidence_json, []),
      ...(row.claimed_by ? { claimedBy: row.claimed_by } : {}),
      ...(row.claimed_at ? { claimedAt: row.claimed_at } : {}),
      ...(row.assignee ? { assignee: row.assignee } : {}),
      ...(() => {
        const reviewers = parseReviewers(row.reviewers_json, row.reviewer);
        const reviewPolicy = parseReviewPolicy(row.review_policy);
        const reviewConfirmations = parseReviewConfirmations(
          row.review_confirmations_json,
          reviewers,
        );
        return {
          ...(reviewers.length > 0 ? { reviewers } : {}),
          ...(reviewers.length > 0 && reviewPolicy ? { reviewPolicy } : {}),
          ...(reviewConfirmations.length > 0 ? { reviewConfirmations } : {}),
        };
      })(),
      ...(row.priority === 'high' || row.priority === 'normal' || row.priority === 'low'
        ? { priority: row.priority }
        : {}),
      ...(row.created_by ? { createdBy: row.created_by } : {}),
      ...(row.created_at ? { createdAt: row.created_at } : {}),
      ...(row.started_at ? { startedAt: row.started_at } : {}),
      ...(row.done_at ? { doneAt: row.done_at } : {}),
      ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
      comments,
      updatedAt: row.updated_at,
    };
  }

  private mapDocumentFieldValues(
    rows: readonly RawDocumentFieldValueRow[],
  ): Map<string, DocumentFieldValuesMap> {
    const byDoc = new Map<string, DocumentFieldValuesMap>();
    for (const row of rows) {
      if (!isValidDocumentFieldKey(row.key)) continue;
      const parsed = safeJsonParse<unknown>(row.value_json, undefined);
      if (typeof parsed !== 'string' && typeof parsed !== 'boolean') continue;
      let map = byDoc.get(row.document_id);
      if (!map) {
        map = {};
        byDoc.set(row.document_id, map);
      }
      map[row.key] = {
        value: parsed as DocumentFieldPrimitive,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by,
      };
    }
    return byDoc;
  }

  private getDocumentFieldValuesMap(docId: string): DocumentFieldValuesMap | undefined {
    const rows = this.db
      .prepare(
        'SELECT document_id, key, value_json, updated_at, updated_by FROM document_field_values WHERE document_id = ? ORDER BY key ASC',
      )
      .all(docId) as unknown as RawDocumentFieldValueRow[];
    const map = this.mapDocumentFieldValues(rows).get(docId);
    return map && Object.keys(map).length > 0 ? map : undefined;
  }

  private mapDocument(
    row: RawDocumentRow,
    fieldValues?: DocumentFieldValuesMap,
    extra?: {
      htmlOmitted?: boolean;
      htmlHash?: string;
      sectionTitles?: string[];
      hasBoard?: boolean;
      boardJson?: string;
    },
  ): PharosDocument {
    return {
      id: row.id,
      projectId: row.project_id,
      folder: row.folder,
      topic: row.folder,
      parentDocumentId: row.parent_document_id,
      sortOrder: row.sort_order,
      supersededBy: row.superseded_by,
      title: row.title,
      kind: row.kind as PharosDocument['kind'],
      summary: row.summary,
      takeaway: row.takeaway,
      certainty: row.certainty as PharosDocument['certainty'],
      html: row.html,
      ...(extra?.htmlOmitted ? { htmlOmitted: true } : {}),
      ...(extra?.htmlHash ? { htmlHash: extra.htmlHash } : {}),
      ...(extra?.sectionTitles ? { sectionTitles: extra.sectionTitles } : {}),
      ...(extra?.hasBoard ? { hasBoard: true } : {}),
      ...(extra?.boardJson !== undefined ? { boardJson: extra.boardJson } : {}),
      sourceFileIds: safeJsonParse<string[]>(row.sources_json, []),
      qualityWarnings: safeJsonParse<string[]>(row.warnings_json, []),
      comments: safeJsonParse<DocumentComment[]>(row.comments_json, []),
      pinned: row.pinned === 1,
      ...(fieldValues && Object.keys(fieldValues).length > 0 ? { fieldValues } : {}),
      ...(row.last_viewed_at ? { lastViewedAt: row.last_viewed_at } : {}),
      ...(row.revision_number != null && Number(row.revision_number) >= 1
        ? { revisionNumber: Number(row.revision_number) }
        : { revisionNumber: 1 }),
      ...(row.last_viewed_revision != null && Number(row.last_viewed_revision) >= 1
        ? { lastViewedRevision: Number(row.last_viewed_revision) }
        : {}),
      ...(row.last_content_updated_at ? { lastContentUpdatedAt: row.last_content_updated_at } : {}),
      ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
      updatedAt: row.updated_at,
    };
  }

  private mapRequest(row: RawRequestRow): ReportRequest {
    return {
      id: row.id,
      projectId: row.project_id,
      ...(row.document_id ? { documentId: row.document_id } : {}),
      targetFolder: row.target_folder,
      prompt: row.prompt,
      kind: row.kind as ReportRequest['kind'],
      status: row.status as ReportRequest['status'],
      referenceFileIds: safeJsonParse<string[]>(row.reference_files_json, []),
      ...(row.result_document_id ? { resultDocumentId: row.result_document_id } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapDecision(row: RawDecisionRow): Decision {
    return {
      id: row.id,
      projectId: row.project_id,
      ...(row.document_id ? { documentId: row.document_id } : {}),
      ...(row.stage_id ? { stageId: row.stage_id } : {}),
      title: row.title,
      context: row.context,
      options: safeJsonParse<DecisionOption[]>(row.options_json, []),
      status: row.status as Decision['status'],
      ...(row.chosen_option ? { chosenOptionId: row.chosen_option } : {}),
      ...(row.decided_by ? { decidedBy: row.decided_by as DecisionActor } : {}),
      ...(row.owner_note ? { ownerNote: row.owner_note } : {}),
      sourceFileIds: safeJsonParse<string[]>(row.sources_json, []),
      ...(row.due_date ? { dueDate: row.due_date } : {}),
      comments: safeJsonParse<DecisionComment[]>(row.comments_json ?? null, []),
      updatedAt: row.updated_at,
    };
  }

  private mapFile(row: RawFileRow): AttachedFile {
    let hasContent = false;
    if (row.storage_key) {
      try {
        const abs = resolveSafeStoragePath(this.paths.filesDir, row.storage_key);
        const st = lstatSync(abs);
        hasContent = !st.isSymbolicLink() && st.isFile();
      } catch {
        hasContent = false;
      }
    }
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      folder: row.folder,
      topic: row.folder,
      fileType: row.file_type as AttachedFile['fileType'],
      ...(row.mime_type ? { mimeType: row.mime_type } : {}),
      sizeLabel: row.size_label,
      hasContent,
      ...(row.location_type
        ? { locationType: row.location_type as FileLocationType }
        : hasContent
          ? { locationType: 'attached' as const }
          : {}),
      ...(row.location ? { location: row.location } : {}),
      certainty: row.certainty as AttachedFile['certainty'],
      updatedAt: row.updated_at,
      summary: row.summary,
      previewSections: safeJsonParse<FilePreviewSection[]>(row.preview_sections_json, []),
    };
  }

  // ── Lookups & Full Workspace Read ──────────────────────────────────────────

  countProjects(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM projects').get() as { cnt: number };
    return Number(row.cnt);
  }

  resolveProject(idOrSlug: string): Project {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE id = ? OR slug = ? LIMIT 1')
      .get(idOrSlug, idOrSlug) as RawProjectRow | undefined;
    if (!row) {
      throw new PharosStoreError(`Project not found: ${idOrSlug}`, 404);
    }
    return this.mapProject(row);
  }

  private getCachedDocumentMeta(
    docId: string,
    updatedAt: string,
    htmlBytes: number,
  ): CachedDocumentMeta | undefined {
    const hit = this.documentMetaCache.get(docId);
    if (!hit) return undefined;
    if (hit.updatedAt !== updatedAt || hit.htmlBytes !== htmlBytes) {
      this.documentMetaCache.delete(docId);
      return undefined;
    }
    this.documentMetaCache.delete(docId);
    this.documentMetaCache.set(docId, hit);
    return hit;
  }

  private setCachedDocumentMeta(
    docId: string,
    kind: string,
    updatedAt: string,
    htmlBytes: number,
    html: string,
  ): CachedDocumentMeta {
    this.documentMetaCache.delete(docId);
    const boardBlock = extractBoardBlockFromHtml(html);
    const hasBoard = kind === 'board' || boardBlock !== null;
    const entry: CachedDocumentMeta = {
      updatedAt,
      htmlBytes,
      htmlHash: hashReportHtml(html),
      sectionTitles: extractReportSectionTitles(html),
      hasBoard,
      ...(boardBlock ? { boardJson: boardBlock } : {}),
    };
    while (this.documentMetaCache.size >= MAX_DOC_META_CACHE_ENTRIES) {
      const oldest = this.documentMetaCache.keys().next().value;
      if (oldest === undefined) break;
      this.documentMetaCache.delete(oldest);
    }
    this.documentMetaCache.set(docId, entry);
    return entry;
  }

  getWorkspace(opts?: GetWorkspaceOptions): WorkspaceData {
    const slim = Boolean(opts?.slim);
    const includeMeta = opts?.includeMeta !== false;
    const projects = (
      this.db
        .prepare('SELECT * FROM projects ORDER BY sort_order ASC, rowid ASC')
        .all() as unknown as RawProjectRow[]
    ).map((r) => this.mapProject(r));
    const stages = (
      this.db
        .prepare('SELECT * FROM stages ORDER BY project_id ASC, sort_order ASC')
        .all() as unknown as RawStageRow[]
    ).map((r) => this.mapStage(r));
    const commentRows = this.db
      .prepare('SELECT * FROM item_comments ORDER BY created_at ASC, rowid ASC')
      .all() as unknown as RawItemCommentRow[];
    const commentsByItemId = new Map<string, ItemComment[]>();
    for (const row of commentRows) {
      const mapped = this.mapItemComment(row);
      const list = commentsByItemId.get(mapped.itemId);
      if (list) list.push(mapped);
      else commentsByItemId.set(mapped.itemId, [mapped]);
    }
    const items = (
      this.db.prepare('SELECT * FROM items ORDER BY rowid ASC').all() as unknown as RawItemRow[]
    ).map((r) => this.mapItem(r, commentsByItemId.get(r.id) ?? []));
    const fieldValueRows = this.db
      .prepare(
        'SELECT document_id, key, value_json, updated_at, updated_by FROM document_field_values ORDER BY document_id ASC, key ASC',
      )
      .all() as unknown as RawDocumentFieldValueRow[];
    const fieldValuesByDocId = this.mapDocumentFieldValues(fieldValueRows);

    let documents: PharosDocument[];
    if (!slim) {
      documents = (
        this.db
          .prepare('SELECT * FROM documents ORDER BY updated_at DESC, rowid DESC')
          .all() as unknown as RawDocumentRow[]
      ).map((r) => this.mapDocument(r, fieldValuesByDocId.get(r.id)));
    } else if (!includeMeta) {
      // Zero HTML blob reads for internal MCP summary / snapshot / inbox queries
      const slimRows = this.db
        .prepare(
          `SELECT id, project_id, folder, title, kind, summary, takeaway, certainty,
                  parent_document_id, sort_order, superseded_by,
                  '' AS html, sources_json, warnings_json, comments_json, pinned,
                  last_viewed_at, revision_number, last_viewed_revision, last_content_updated_at,
                  archived_at, updated_at
           FROM documents
           ORDER BY updated_at DESC, rowid DESC`,
        )
        .all() as unknown as RawDocumentRow[];
      documents = slimRows.map((r) =>
        this.mapDocument(r, fieldValuesByDocId.get(r.id), { htmlOmitted: true }),
      );
    } else {
      type SlimDocRow = Omit<RawDocumentRow, 'html'> & { html_bytes: number };
      const slimRows = this.db
        .prepare(
          `SELECT id, project_id, folder, title, kind, summary, takeaway, certainty,
                  parent_document_id, sort_order, superseded_by,
                  sources_json, warnings_json, comments_json, pinned,
                  last_viewed_at, revision_number, last_viewed_revision, last_content_updated_at,
                  archived_at, updated_at, octet_length(html) AS html_bytes
           FROM documents
           ORDER BY updated_at DESC, rowid DESC`,
        )
        .all() as unknown as SlimDocRow[];

      const metaById = new Map<string, CachedDocumentMeta>();
      const missingMeta = new Map<string, { kind: string; updatedAt: string; htmlBytes: number }>();
      for (const row of slimRows) {
        const htmlBytes = Number(row.html_bytes ?? 0);
        const hit = this.getCachedDocumentMeta(row.id, row.updated_at, htmlBytes);
        if (hit) {
          metaById.set(row.id, hit);
        } else {
          missingMeta.set(row.id, { kind: row.kind, updatedAt: row.updated_at, htmlBytes });
        }
      }

      if (missingMeta.size > 0) {
        const missingIds = [...missingMeta.keys()];
        const BATCH_SIZE = 200;
        for (let offset = 0; offset < missingIds.length; offset += BATCH_SIZE) {
          const batch = missingIds.slice(offset, offset + BATCH_SIZE);
          const placeholders = batch.map(() => '?').join(', ');
          const htmlRows = this.db
            .prepare(`SELECT id, html FROM documents WHERE id IN (${placeholders})`)
            .all(...batch) as Array<{ id: string; html: string }>;
          for (const hRow of htmlRows) {
            const info = missingMeta.get(hRow.id);
            if (!info) continue;
            metaById.set(
              hRow.id,
              this.setCachedDocumentMeta(
                hRow.id,
                info.kind,
                info.updatedAt,
                info.htmlBytes,
                hRow.html,
              ),
            );
          }
        }
      }

      documents = slimRows.map((r) => {
        const meta = metaById.get(r.id);
        return this.mapDocument(
          { ...r, html: '' },
          fieldValuesByDocId.get(r.id),
          {
            htmlOmitted: true,
            ...(meta?.htmlHash ? { htmlHash: meta.htmlHash } : {}),
            ...(meta?.sectionTitles ? { sectionTitles: meta.sectionTitles } : {}),
            ...(meta?.hasBoard ? { hasBoard: true } : {}),
            ...(meta?.boardJson !== undefined ? { boardJson: meta.boardJson } : {}),
          },
        );
      });
    }

    const requests = (
      this.db
        .prepare('SELECT * FROM requests ORDER BY created_at DESC, rowid DESC')
        .all() as unknown as RawRequestRow[]
    ).map((r) => this.mapRequest(r));
    const decisions = (
      this.db
        .prepare('SELECT * FROM decisions ORDER BY updated_at DESC, rowid DESC')
        .all() as unknown as RawDecisionRow[]
    ).map((r) => this.mapDecision(r));
    const files = (
      this.db.prepare('SELECT * FROM files ORDER BY rowid ASC').all() as unknown as RawFileRow[]
    ).map((r) => this.mapFile(r));

    return {
      projects,
      stages,
      items,
      documents,
      requests,
      decisions,
      files,
      tidySuggestions: this.openTidySuggestions(),
    };
  }

  // ── Seed / Reset ───────────────────────────────────────────────────────────

  seedIfEmpty(
    data: WorkspaceDataInput,
    starterFiles?: ReadonlyArray<{ fileId: string; content: string | Buffer }>,
  ): boolean {
    if (this.countProjects() > 0) return false;
    this.replaceWorkspace(data, starterFiles);
    return true;
  }

  replaceWorkspace(
    raw: WorkspaceDataInput,
    starterFiles?: ReadonlyArray<{ fileId: string; content: string | Buffer }>,
  ): void {
    const data = WorkspaceDataSchema.parse(raw);
    const slimDoc = data.documents.find((d) => d.htmlOmitted || d.html.trim().length === 0);
    if (slimDoc) {
      throw new PharosStoreError(
        `Cannot replace workspace with slim/omitted document HTML ("${slimDoc.id}"); pass full documents from getWorkspace({ slim: false }).`,
        400,
      );
    }
    const starterById = new Map((starterFiles ?? []).map((f) => [f.fileId, f.content]));

    this.withTransaction(() => {
      this.db.exec(`
        DELETE FROM tidy_suggestions;
        DELETE FROM decisions;
        DELETE FROM requests;
        DELETE FROM document_revisions;
        DELETE FROM document_field_values;
        DELETE FROM documents;
        DELETE FROM item_comments;
        DELETE FROM items;
        DELETE FROM stages;
        DELETE FROM files;
        DELETE FROM projects;
      `);

      // Validate 1-level parent links before inserting (parents first so FK holds in any order)
      const projById = new Map(data.projects.map((p) => [p.id, p]));
      for (const p of data.projects) {
        if (!p.parentProjectId) continue;
        if (p.parentProjectId === p.id) {
          throw new PharosStoreError(`Project "${p.id}" cannot be its own parent`, 400);
        }
        const parent = projById.get(p.parentProjectId);
        if (!parent) {
          throw new PharosStoreError(`Parent project not found: ${p.parentProjectId}`, 404);
        }
        if (parent.parentProjectId) {
          throw new PharosStoreError(
            `Subprojects cannot be nested deeper than 1 level ("${parent.name}" is already a subproject)`,
            400,
          );
        }
      }
      const orderedProjects = [
        ...data.projects.filter((p) => !p.parentProjectId),
        ...data.projects.filter((p) => Boolean(p.parentProjectId)),
      ];

      const insProj = this.db.prepare(`
        INSERT INTO projects (id, name, slug, category, summary, goal, status, accent, icon, parent_project_id, pinned, archived_at, sort_order, section_name, current_stage_id, deployments_json, is_sample, last_viewed_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [idx, p] of orderedProjects.entries()) {
        const normalizedDeps = normalizeProjectDeployments(p.deployments);
        insProj.run(
          p.id,
          p.name,
          p.slug,
          p.category,
          p.summary,
          p.goal,
          p.status,
          p.accent,
          p.icon ?? null,
          p.parentProjectId ?? null,
          p.pinned ? 1 : 0,
          p.archivedAt ?? null,
          p.sortOrder ?? idx,
          p.sectionName ?? null,
          p.currentStageId,
          normalizedDeps.length > 0 ? JSON.stringify(normalizedDeps) : null,
          p.isSample ? 1 : 0,
          p.lastViewedAt ?? null,
          p.updatedAt,
        );
      }

      const insStage = this.db.prepare(`
        INSERT INTO stages (id, project_id, title, sort_order, status, summary, target_date, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of data.stages) {
        insStage.run(
          s.id,
          s.projectId,
          s.title,
          s.order,
          s.status,
          s.summary,
          s.targetDate ?? null,
          s.version ?? null,
        );
      }

      const insItem = this.db.prepare(`
        INSERT INTO items (id, project_id, stage_id, title, kind, status, due_date, summary, done_when, outcomes_json, depends_on_json, related_docs_json, evidence_json, claimed_by, claimed_at, assignee, reviewer, reviewers_json, review_policy, review_confirmations_json, priority, created_by, created_at, started_at, done_at, archived_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insComment = this.db.prepare(`
        INSERT INTO item_comments (id, item_id, author, recipient, body, requires_ack, resolved_at, resolved_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const i of data.items) {
        insItem.run(
          i.id,
          i.projectId,
          i.stageId ?? null,
          i.title,
          i.kind,
          i.status,
          i.dueDate ?? null,
          i.summary,
          i.doneWhen ?? null,
          JSON.stringify(i.outcomes ?? []),
          JSON.stringify(i.dependsOnItemIds ?? []),
          JSON.stringify(i.relatedDocumentIds ?? []),
          JSON.stringify(i.evidenceFileIds ?? []),
          i.claimedBy ?? null,
          i.claimedAt ?? null,
          i.assignee ?? null,
          i.reviewers?.[0] ?? null,
          i.reviewers && i.reviewers.length > 0 ? JSON.stringify(i.reviewers) : null,
          i.reviewers && i.reviewers.length > 0 ? (i.reviewPolicy ?? null) : null,
          i.reviewConfirmations && i.reviewConfirmations.length > 0
            ? JSON.stringify(i.reviewConfirmations)
            : null,
          i.priority ?? null,
          i.createdBy ?? null,
          i.createdAt ?? null,
          i.startedAt ?? null,
          i.doneAt ?? null,
          i.archivedAt ?? null,
          i.updatedAt,
        );
        for (const c of i.comments ?? []) {
          insComment.run(
            c.id,
            i.id,
            c.author,
            c.to ?? null,
            c.body,
            c.requiresAck ? 1 : 0,
            c.resolvedAt ?? null,
            c.resolvedBy ?? null,
            c.createdAt,
            c.updatedAt ?? null,
          );
        }
      }

      const insDoc = this.db.prepare(`
        INSERT INTO documents (id, project_id, folder, sort_order, title, kind, summary, takeaway,
          certainty, html, sources_json, warnings_json, comments_json, pinned, last_viewed_at,
          revision_number, last_viewed_revision, last_content_updated_at, archived_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insDocRev = this.db.prepare(`
        INSERT OR REPLACE INTO document_revisions (document_id, revision_number, title, summary, takeaway, html, html_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insFieldVal = this.db.prepare(`
        INSERT INTO document_field_values (document_id, key, value_json, updated_at, updated_by)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const d of data.documents) {
        const storedHtml = prepareStoredReportHtml(d.html, d.title);
        const warnings =
          d.qualityWarnings.length > 0
            ? d.qualityWarnings
            : lintVisualReportHtml(storedHtml, {
                takeaway: d.takeaway,
                sourceFileIds: d.sourceFileIds,
              }).warnings;
        const revNum = d.revisionNumber ?? 1;
        const contentUpdatedAt = d.lastContentUpdatedAt ?? d.updatedAt;
        insDoc.run(
          d.id,
          d.projectId,
          d.folder,
          d.sortOrder ?? 0,
          d.title,
          d.kind,
          d.summary,
          d.takeaway,
          d.certainty,
          storedHtml,
          JSON.stringify(d.sourceFileIds ?? []),
          JSON.stringify(warnings),
          JSON.stringify(d.comments ?? []),
          d.pinned ? 1 : 0,
          d.lastViewedAt ?? null,
          revNum,
          d.lastViewedRevision ?? null,
          contentUpdatedAt,
          d.archivedAt ?? null,
          d.updatedAt,
        );
        insDocRev.run(
          d.id,
          revNum,
          d.title,
          d.summary,
          d.takeaway,
          storedHtml,
          hashReportHtml(storedHtml),
          contentUpdatedAt,
        );
        if (d.fieldValues) {
          for (const [key, entry] of Object.entries(d.fieldValues)) {
            insFieldVal.run(
              d.id,
              key,
              JSON.stringify(entry.value),
              entry.updatedAt,
              entry.updatedBy,
            );
          }
        }
      }

      // A full export may list children and older reports before their targets.
      // Install links only after all rows exist, checking each edge in the transaction.
      const linkDoc = this.db.prepare(
        'UPDATE documents SET parent_document_id = ?, superseded_by = ? WHERE id = ?',
      );
      for (const d of data.documents) {
        if (!d.parentDocumentId && !d.supersededBy) continue;
        this.validateDocumentLinksInTx(d.projectId, d.id, d, { restoring: true });
        linkDoc.run(d.parentDocumentId ?? null, d.supersededBy ?? null, d.id);
      }

      const insReq = this.db.prepare(`
        INSERT INTO requests (id, project_id, document_id, target_folder, prompt, kind, status, reference_files_json, result_document_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of data.requests) {
        insReq.run(
          r.id,
          r.projectId,
          r.documentId ?? null,
          r.targetFolder,
          r.prompt,
          r.kind,
          r.status,
          JSON.stringify(r.referenceFileIds ?? []),
          r.resultDocumentId ?? null,
          r.createdAt,
          r.updatedAt,
        );
      }

      const insDec = this.db.prepare(`
        INSERT INTO decisions (id, project_id, document_id, stage_id, title, context, options_json, recommendation, status, chosen_option, decided_by, owner_note, sources_json, due_date, comments_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const d of data.decisions) {
        const rec = d.options.find((o) => o.recommended)?.id ?? null;
        insDec.run(
          d.id,
          d.projectId,
          d.documentId ?? null,
          d.stageId ?? null,
          d.title,
          d.context,
          JSON.stringify(d.options),
          rec,
          d.status,
          d.chosenOptionId ?? null,
          d.decidedBy ?? null,
          d.ownerNote ?? null,
          JSON.stringify(d.sourceFileIds ?? []),
          d.dueDate ?? null,
          JSON.stringify(d.comments ?? []),
          d.updatedAt,
        );
      }

      const insTidy = this.db.prepare(`
        INSERT INTO tidy_suggestions (id, project_id, document_id, decision_id, reason, suggested_by, target_version, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of data.tidySuggestions ?? []) {
        const target = this.tidyTarget(s.kind, s.targetId);
        if (target?.projectId !== s.projectId) continue;
        insTidy.run(
          s.id,
          s.projectId,
          s.kind === 'report' ? s.targetId : null,
          s.kind === 'decision' ? s.targetId : null,
          s.reason,
          s.suggestedBy,
          target.version,
          s.createdAt,
        );
      }

      // Pre-validate every file location before writing any starter bytes to disk
      const preparedFiles = data.files.map((f) => {
        const content = starterById.get(f.id);
        const hasStarterContent = content !== undefined;
        const location = f.location?.trim() || null;
        const locationType =
          f.locationType ??
          (location
            ? inferFileLocationType(location, hasStarterContent)
            : hasStarterContent
              ? 'attached'
              : null);
        if (locationType || location) {
          const locCheck = validateFileLocation(locationType ?? undefined, location);
          if (!locCheck.ok) {
            throw new PharosStoreError(locCheck.error, 400);
          }
        }
        return { f, content, locationType, location };
      });

      const insFile = this.db.prepare(`
        INSERT INTO files (id, project_id, name, folder, file_type, mime_type, size_bytes, size_label, storage_key, location_type, location, certainty, summary, preview_sections_json, updated_at, generation)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const { f, content, locationType, location } of preparedFiles) {
        let storageKey: string | null = null;
        let sizeBytes: number | null = null;
        let sizeLabel = f.sizeLabel;
        const mimeType = sanitizeExplicitMimeType(f.mimeType) ?? inferMimeType(f.name);
        if (content !== undefined) {
          const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;
          storageKey = join(
            sanitizeSegment(f.projectId, 'project'),
            `${sanitizeSegment(f.id, 'file')}-${sanitizeSegment(f.name, 'attachment')}`,
          );
          writeBufferAtomicallyToStorage(this.paths.filesDir, storageKey, buf);
          sizeBytes = buf.byteLength;
          sizeLabel = formatBytes(sizeBytes);
        }
        insFile.run(
          f.id,
          f.projectId,
          f.name,
          f.topic ?? f.folder,
          f.fileType,
          mimeType,
          sizeBytes,
          sizeLabel,
          storageKey,
          locationType,
          location,
          f.certainty,
          f.summary,
          JSON.stringify(f.previewSections ?? []),
          f.updatedAt,
          randomBytes(12).toString('hex'),
        );
      }
    });
    this.documentTextCache.clear();
    this.documentMetaCache.clear();
  }

  // ── MCP Read Tools ─────────────────────────────────────────────────────────

  /** What agents read: the workspace without the reports and tasks the owner archived. */
  private withoutArchived(ws: WorkspaceData): WorkspaceData {
    return {
      ...ws,
      items: ws.items.filter((i) => !i.archivedAt),
      documents: ws.documents.filter((d) => !d.archivedAt),
    };
  }

  private buildProjectSummaryRows(ws: WorkspaceData): ProjectSummaryRow[] {
    const today = todayDateIso();
    const baseRows = ws.projects.map((project) => {
      const stages = ws.stages.filter((s) => s.projectId === project.id);
      const items = ws.items.filter((i) => i.projectId === project.id);
      const docs = ws.documents.filter((d) => d.projectId === project.id);
      const files = ws.files.filter((f) => f.projectId === project.id);
      const openDecisions = ws.decisions.filter(
        (d) => d.projectId === project.id && d.status === 'open',
      ).length;
      const openRequests = ws.requests.filter(
        (r) => r.projectId === project.id && r.status === 'open',
      ).length;
      const prog = computeProjectProgress(stages, items);
      const currentStage =
        stages.find((s) => s.id === project.currentStageId)?.title ??
        stages.find((s) => s.status === 'active')?.title ??
        null;
      const next = findNextDeadline(items, stages, today);

      return {
        id: project.id,
        name: project.name,
        slug: project.slug,
        category: project.category,
        summary: project.summary,
        goal: project.goal,
        status: project.status,
        parentProjectId: project.parentProjectId ?? null,
        pinned: Boolean(project.pinned),
        archivedAt: project.archivedAt ?? null,
        sortOrder: project.sortOrder ?? 0,
        sectionName: project.sectionName ?? null,
        subprojectCount: 0,
        subprojectRollup: null as SubprojectRollup | null,
        isSample: project.isSample,
        currentStage,
        progressPercent: prog.percent,
        completedStages: prog.completedStages,
        totalStages: prog.totalStages,
        openDecisions,
        openRequests,
        documentCount: docs.length,
        fileCount: files.length,
        nextDeadline: next
          ? { title: next.title, dueDate: next.dueDate, daysUntil: next.daysUntil }
          : null,
        lastViewedAt: project.lastViewedAt ?? null,
        updatedAt: project.updatedAt,
      };
    });

    const childrenByParent = new Map<string, ProjectSummaryRow[]>();
    for (const row of baseRows) {
      if (!row.parentProjectId) continue;
      const list = childrenByParent.get(row.parentProjectId);
      if (list) list.push(row);
      else childrenByParent.set(row.parentProjectId, [row]);
    }

    return baseRows.map((row) => {
      const children = childrenByParent.get(row.id) ?? [];
      if (children.length === 0) return row;
      return {
        ...row,
        subprojectCount: children.length,
        subprojectRollup: computeSubprojectRollup(children),
      };
    });
  }

  listProjectsSummary(filter?: {
    status?: Project['status'];
    category?: string;
    parentProjectId?: string;
  }): ProjectSummaryRow[] {
    const ws = this.withoutArchived(this.getWorkspace({ slim: true, includeMeta: false }));
    let resolvedParentFilter: string | 'root' | undefined;
    if (filter?.parentProjectId) {
      const raw = filter.parentProjectId.trim();
      resolvedParentFilter = raw.toLowerCase() === 'root' ? 'root' : this.resolveProject(raw).id;
    }

    return this.buildProjectSummaryRows(ws)
      .filter((p) => !filter?.status || p.status === filter.status)
      .filter(
        (p) =>
          !filter?.category || p.category.toLowerCase() === filter.category.trim().toLowerCase(),
      )
      .filter((p) => {
        if (!resolvedParentFilter) return true;
        if (resolvedParentFilter === 'root') return p.parentProjectId === null;
        return p.parentProjectId === resolvedParentFilter;
      });
  }

  getProjectSnapshot(idOrSlug: string, opts?: { includeArchived?: boolean }) {
    const project = this.resolveProject(idOrSlug);
    const all = this.getWorkspace({ slim: true, includeMeta: false });
    const ws = opts?.includeArchived ? all : this.withoutArchived(all);
    const stages = ws.stages.filter((s) => s.projectId === project.id);
    const items = ws.items.filter((i) => i.projectId === project.id);
    const docs = ws.documents.filter((d) => d.projectId === project.id);
    const files = ws.files.filter((f) => f.projectId === project.id);
    const requests = ws.requests.filter((r) => r.projectId === project.id);
    const decisions = ws.decisions.filter((d) => d.projectId === project.id);
    const progress = computeProjectProgress(stages, items);
    const folders = computeProjectFolders(docs, files);

    const allSummaries = this.buildProjectSummaryRows(ws);
    const parentRow = project.parentProjectId
      ? ws.projects.find((p) => p.id === project.parentProjectId)
      : undefined;
    const subprojects = allSummaries.filter((s) => s.parentProjectId === project.id);
    const subprojectRollup = computeSubprojectRollup(subprojects);

    return {
      project,
      parentProject: parentRow
        ? {
            id: parentRow.id,
            name: parentRow.name,
            slug: parentRow.slug,
            category: parentRow.category,
            status: parentRow.status,
          }
        : null,
      subprojects,
      subprojectRollup,
      progress,
      stages,
      items,
      folders,
      topics: folders,
      documents: docs.map(({ html: _html, htmlOmitted: _omitted, ...meta }) => ({
        ...meta,
        reportUrl: `/reports/${meta.id}`,
      })),
      files: files.map((f) => ({
        id: f.id,
        name: f.name,
        folder: f.folder,
        topic: f.folder,
        fileType: f.fileType,
        sizeLabel: f.sizeLabel,
        hasContent: Boolean(f.hasContent),
        locationType: f.locationType ?? 'attached',
        location: f.location ?? null,
        certainty: f.certainty,
        summary: f.summary,
        updatedAt: f.updatedAt,
        contentUrl: f.hasContent ? `/api/files/${f.id}/content` : null,
      })),
      openRequests: requests.filter((r) => r.status === 'open'),
      decisions,
      tidySuggestions: (ws.tidySuggestions ?? []).filter((s) => s.projectId === project.id),
    };
  }

  listInbox(rawOptions: ListInboxOptions = {}) {
    const opts = ListInboxInputSchema.parse(rawOptions);
    // Archived reports and tasks stay out; a task still waits on (or is freed by) an archived one
    const all = this.getWorkspace({ slim: true, includeMeta: false });
    const ws = this.withoutArchived(all);
    const filterProjectId = opts.projectId ? this.resolveProject(opts.projectId).id : undefined;
    const projectById = new Map(ws.projects.map((p) => [p.id, p]));
    const projectName = (id: string) => projectById.get(id)?.name ?? id;
    const includeResolved = opts.includeResolved ?? false;
    const targetAgent = opts.forAgent?.toLowerCase();

    const requests = ws.requests
      .filter((r) => !filterProjectId || r.projectId === filterProjectId)
      .filter((r) => (includeResolved ? true : r.status === 'open'))
      .map((r) => ({ ...r, projectName: projectName(r.projectId) }));

    const decisions = ws.decisions
      .filter((d) => !filterProjectId || d.projectId === filterProjectId)
      .filter((d) => (includeResolved ? true : d.status === 'open'))
      .map((d) => ({ ...d, projectName: projectName(d.projectId) }));

    const itemById = new Map(all.items.map((i) => [i.id, i]));
    const stageOrderById = new Map(ws.stages.map((s) => [s.id, s.order]));
    const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

    const ready: ReadyTaskRow[] = ws.items
      .filter((item) => !filterProjectId || item.projectId === filterProjectId)
      .filter((item) => item.status === 'open')
      .filter((item) => !item.claimedBy)
      .filter(
        (item) =>
          opts.readyScope !== 'claimable' || agentMatchesClaimScope(item.assignee, opts.forAgent),
      )
      .filter((item) =>
        item.dependsOnItemIds.every((depId) => itemById.get(depId)?.status === 'done'),
      )
      .sort((a, b) => {
        const byProject = cmpText(a.projectId, b.projectId);
        if (byProject !== 0) return byProject;
        const orderA = a.stageId
          ? (stageOrderById.get(a.stageId) ?? Number.MAX_SAFE_INTEGER)
          : Number.MAX_SAFE_INTEGER;
        const orderB = b.stageId
          ? (stageOrderById.get(b.stageId) ?? Number.MAX_SAFE_INTEGER)
          : Number.MAX_SAFE_INTEGER;
        if (orderA !== orderB) return orderA - orderB;
        return cmpText(a.id, b.id);
      })
      .map((item) => ({
        id: item.id,
        projectId: item.projectId,
        projectName: projectName(item.projectId),
        title: item.title,
        stageId: item.stageId ?? null,
        inActiveStage:
          !!item.stageId && item.stageId === projectById.get(item.projectId)?.currentStageId,
        kind: item.kind,
        ...(item.priority ? { priority: item.priority } : {}),
        ...(item.assignee ? { assignee: item.assignee } : {}),
        ...(item.reviewers && item.reviewers.length > 0 ? { reviewers: item.reviewers } : {}),
        ...(item.dueDate ? { dueDate: item.dueDate } : {}),
        ...(item.doneWhen ? { doneWhen: item.doneWhen } : {}),
      }));

    const activeProjectIds = new Set(
      ws.projects.filter((p) => !p.archivedAt).map((p) => p.id),
    );
    const needsReview: ReviewTaskRow[] = [];
    for (const item of ws.items) {
      if (filterProjectId) {
        if (item.projectId !== filterProjectId) continue;
      } else if (!activeProjectIds.has(item.projectId)) {
        continue;
      }
      const reviewers = item.reviewers ?? [];
      if (reviewers.length === 0) continue;

      const eligibleReviewers = new Set(
        reviewers
          .map((r) => r.trim().toLowerCase())
          .filter(
            (r) =>
              Boolean(r) &&
              !agentMatchesIdentity(r, item.claimedBy) &&
              !agentMatchesIdentity(r, item.assignee),
          ),
      );
      if (eligibleReviewers.size === 0) continue;

      const eligiblePeerReviewers = new Set(
        [...eligibleReviewers].filter((r) => r !== 'owner'),
      );

      if (
        targetAgent &&
        (agentMatchesIdentity(targetAgent, item.claimedBy) ||
          agentMatchesIdentity(targetAgent, item.assignee))
      ) {
        continue;
      }

      const targetParsed = targetAgent ? parseAgentIdentity(targetAgent) : null;
      const matchedEligibleReviewers = targetAgent
        ? [...eligibleReviewers].filter((r) => {
            if (r === targetAgent) return true;
            const rParsed = parseAgentIdentity(r);
            if (!targetParsed?.baseHandle || rParsed.baseHandle !== targetParsed.baseHandle) {
              return false;
            }
            if (targetParsed.orchestrator) {
              return !rParsed.orchestrator;
            }
            return true;
          })
        : [];
      if (targetAgent) {
        if (matchedEligibleReviewers.length === 0) continue;
      } else if (eligiblePeerReviewers.size === 0) {
        continue;
      }

      const matchedReviewerSet = new Set(matchedEligibleReviewers);
      const openReviewNoteCount = (item.comments ?? []).filter((c) => {
        if (c.resolvedAt) return false;
        const targets = parseRecipientTargets(c.to);
        if (targets.length === 0) return false;
        const author = c.author.trim().toLowerCase();
        if (targetAgent) {
          // Never count a reviewer's own notes (whether direct, aliased, scoped, or broadcast),
          // and never widen a scoped caller (otopus:claude#7) to receive notes explicitly addressed
          // to a sibling run (otopus:codex#8).
          const authorParsed = parseAgentIdentity(author);
          if (
            author === targetAgent ||
            matchedReviewerSet.has(author) ||
            (authorParsed.baseHandle &&
              (authorParsed.baseHandle === targetParsed?.baseHandle ||
                matchedEligibleReviewers.some(
                  (mr) => parseAgentIdentity(mr).baseHandle === authorParsed.baseHandle,
                )))
          ) {
            return false;
          }
          return recipientIncludes(c.to, targetAgent, c.author);
        }
        if (targets.includes('all')) {
          return [...eligiblePeerReviewers].some((r) => !agentMatchesIdentity(r, author));
        }
        return [...eligiblePeerReviewers].some(
          (r) => !agentMatchesIdentity(r, author) && recipientIncludes(c.to, r, c.author),
        );
      }).length;

      const gate = evaluateItemReviewGate(item);
      const confirmedLowerSet = new Set(
        gate.confirmedReviewers.map((r) => r.trim().toLowerCase()),
      );
      const targetAlreadyConfirmed = targetAgent
        ? matchedEligibleReviewers.every((mr) => confirmedLowerSet.has(mr))
        : false;
      const pendingPeerReviewers = gate.pendingReviewers.filter((r) =>
        eligiblePeerReviewers.has(r.toLowerCase()),
      );
      const needsActionReview =
        (item.status === 'in_progress' || item.status === 'blocked') &&
        !gate.satisfied &&
        (targetAgent
          ? !targetAlreadyConfirmed
          : gate.policy === 'all'
            ? pendingPeerReviewers.length > 0
            : eligiblePeerReviewers.size > 0);
      const awaitingReview = openReviewNoteCount > 0 || needsActionReview;
      if (!includeResolved && !awaitingReview) continue;

      needsReview.push({
        id: item.id,
        projectId: item.projectId,
        projectName: projectName(item.projectId),
        title: item.title,
        stageId: item.stageId ?? null,
        kind: item.kind,
        status: item.status,
        ...(item.priority ? { priority: item.priority } : {}),
        ...(item.assignee ? { assignee: item.assignee } : {}),
        ...(item.claimedBy ? { claimedBy: item.claimedBy } : {}),
        ...(item.claimedAt ? { claimedAt: item.claimedAt } : {}),
        reviewers: [...reviewers],
        reviewPolicy: gate.policy,
        ...(gate.confirmations.length > 0 ? { reviewConfirmations: gate.confirmations } : {}),
        reviewSatisfied: gate.satisfied,
        updatedAt: item.updatedAt,
        openReviewNoteCount,
      });
    }

    const reviewStatusRank = (s: Item['status']) =>
      s === 'in_progress' ? 0 : s === 'blocked' ? 1 : s === 'open' ? 2 : 3;
    needsReview.sort(
      (a, b) =>
        b.openReviewNoteCount - a.openReviewNoteCount ||
        reviewStatusRank(a.status) - reviewStatusRank(b.status) ||
        cmpText(b.updatedAt, a.updatedAt) ||
        cmpText(a.id, b.id),
    );

    // Map documents to actively claimed non-done tasks referencing them. Only attach singular
    // ownership when unambiguous (omit singular relatedItemId if 2+ claimed tasks share a doc,
    // and omit singular claimedBy if 2+ distinct claimants hold tasks linked to the same doc).
    const claimedItemsByDocId = new Map<string, Item[]>();
    for (const item of ws.items) {
      if (filterProjectId && item.projectId !== filterProjectId) continue;
      if (!item.claimedBy || item.status === 'done') continue;
      for (const docId of item.relatedDocumentIds ?? []) {
        const list = claimedItemsByDocId.get(docId);
        if (list) list.push(item);
        else claimedItemsByDocId.set(docId, [item]);
      }
    }
    const resolveLinkedDocClaim = (
      docId: string | undefined,
    ): { claimedBy?: string; relatedItemId?: string } => {
      if (!docId) return {};
      const linked = claimedItemsByDocId.get(docId);
      if (!linked || linked.length === 0) return {};
      const distinctClaimants = new Set(linked.map((i) => i.claimedBy!));
      if (linked.length === 1) {
        return { claimedBy: linked[0]!.claimedBy!, relatedItemId: linked[0]!.id };
      }
      if (distinctClaimants.size === 1) {
        return { claimedBy: linked[0]!.claimedBy! };
      }
      return {};
    };

    // A null entry stays ambiguous even if a third open decision references the document.
    const openDecisionByProject = new Map<string, Map<string, string | null>>();
    for (const { projectId, documentId, status, id } of decisions) {
      if (status !== 'open' || !documentId) continue;
      let byDocument = openDecisionByProject.get(projectId);
      if (!byDocument) {
        byDocument = new Map();
        openDecisionByProject.set(projectId, byDocument);
      }
      byDocument.set(documentId, byDocument.has(documentId) ? null : id);
    }

    const allNotes: InboxNoteRow[] = [];
    for (const item of ws.items) {
      if (filterProjectId && item.projectId !== filterProjectId) continue;
      for (const c of item.comments ?? []) {
        allNotes.push({
          id: c.id,
          projectId: item.projectId,
          projectName: projectName(item.projectId),
          targetKind: 'item',
          targetId: item.id,
          targetTitle: item.title,
          author: c.author,
          ...(c.to ? { to: c.to } : {}),
          body: c.body,
          ...(item.claimedBy ? { claimedBy: item.claimedBy } : {}),
          ...(c.resolvedAt ? { resolvedAt: c.resolvedAt } : {}),
          ...(c.resolvedBy ? { resolvedBy: c.resolvedBy } : {}),
          createdAt: c.createdAt,
        });
      }
    }
    for (const doc of ws.documents) {
      if (filterProjectId && doc.projectId !== filterProjectId) continue;
      const linkedClaim = resolveLinkedDocClaim(doc.id);
      const decisionId = openDecisionByProject.get(doc.projectId)?.get(doc.id);
      for (const c of doc.comments ?? []) {
        allNotes.push({
          id: c.id,
          projectId: doc.projectId,
          projectName: projectName(doc.projectId),
          targetKind: 'document',
          targetId: doc.id,
          targetTitle: doc.title,
          author: c.author,
          ...(c.to ? { to: c.to } : {}),
          body: c.body,
          ...linkedClaim,
          ...(decisionId ? { decisionId } : {}),
          ...(c.resolvedAt ? { resolvedAt: c.resolvedAt } : {}),
          ...(c.resolvedBy ? { resolvedBy: c.resolvedBy } : {}),
          createdAt: c.createdAt,
        });
      }
    }

    for (const dec of ws.decisions) {
      if (filterProjectId && dec.projectId !== filterProjectId) continue;
      const linkedClaim = resolveLinkedDocClaim(dec.documentId);
      for (const c of dec.comments ?? []) {
        allNotes.push({
          id: c.id,
          projectId: dec.projectId,
          projectName: projectName(dec.projectId),
          targetKind: 'decision',
          targetId: dec.id,
          targetTitle: dec.title,
          author: c.author,
          ...(c.to ? { to: c.to } : {}),
          body: c.body,
          ...linkedClaim,
          ...(c.resolvedAt ? { resolvedAt: c.resolvedAt } : {}),
          ...(c.resolvedBy ? { resolvedBy: c.resolvedBy } : {}),
          createdAt: c.createdAt,
        });
      }
    }

    const notes = allNotes
      .filter((n) => (includeResolved ? true : !n.resolvedAt))
      .filter((n) => {
        if (!targetAgent) return parseRecipientTargets(n.to).length > 0;
        return recipientIncludes(n.to, targetAgent, n.author);
      })
      .sort((a, b) => cmpText(b.createdAt, a.createdAt) || cmpText(b.id, a.id));

    return {
      openRequestCount: requests.filter((r) => r.status === 'open').length,
      openDecisionCount: decisions.filter((d) => d.status === 'open').length,
      openNoteCount: notes.filter((n) => !n.resolvedAt).length,
      needsReviewCount: needsReview.length,
      requests,
      decisions,
      ready,
      needsReview,
      notes,
    };
  }

  // ── Cross-Project Global Full-Text Search (REST API only; never an MCP tool) ──

  searchWorkspace(rawInput: SearchWorkspaceInput): SearchWorkspaceResponse {
    const input = SearchWorkspaceInputSchema.parse(rawInput);
    const includeArchived = Boolean(input.includeArchived);
    const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
    const kindSet = new Set<SearchResultKind>(input.kinds ?? SEARCH_RESULT_KINDS);
    const filterProjectId = input.projectId ? this.resolveProject(input.projectId).id : undefined;

    const projectRows = (
      filterProjectId
        ? this.db
            .prepare(
              'SELECT id, name, slug, category, section_name, summary, goal, status, archived_at, updated_at FROM projects WHERE id = ?',
            )
            .all(filterProjectId)
        : this.db
            .prepare(
              'SELECT id, name, slug, category, section_name, summary, goal, status, archived_at, updated_at FROM projects',
            )
            .all()
    ) as Array<{
      id: string;
      name: string;
      slug: string;
      category: string;
      section_name: string | null;
      summary: string;
      goal: string;
      status: string;
      archived_at: string | null;
      updated_at: string;
    }>;

    const projectMetaById = new Map<string, { name: string; archived: boolean }>();
    const projects: SearchableProject[] = [];
    for (const row of projectRows) {
      const archived = Boolean(row.archived_at);
      projectMetaById.set(row.id, { name: row.name, archived });
      if (kindSet.has('project') && (includeArchived || !archived)) {
        projects.push({
          id: row.id,
          name: row.name,
          slug: row.slug,
          category: row.category,
          ...(row.section_name ? { sectionName: row.section_name } : {}),
          summary: row.summary,
          goal: row.goal,
          status: row.status,
          ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
          updatedAt: row.updated_at,
        });
      }
    }

    // Short-circuit when scoped to a single archived project and includeArchived is false
    if (filterProjectId && !includeArchived && projectMetaById.get(filterProjectId)?.archived) {
      return { query: input.q.replace(/\s+/g, ' ').trim(), total: 0, limit, results: [] };
    }

    const documents: SearchableDocument[] = [];
    if (kindSet.has('document')) {
      const clauses: string[] = [];
      const params: string[] = [];
      if (filterProjectId) {
        clauses.push('d.project_id = ?');
        params.push(filterProjectId);
      }
      if (!includeArchived) {
        clauses.push('d.archived_at IS NULL');
        clauses.push('p.archived_at IS NULL');
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      // Fetch lightweight metadata + octet_length(d.html) without reading HTML blobs for cached docs
      const docRows = this.db
        .prepare(
          `SELECT d.id, d.project_id, d.folder, d.title, d.summary, d.takeaway, d.comments_json,
                  d.archived_at, d.updated_at, octet_length(d.html) AS html_bytes
           FROM documents d
           INNER JOIN projects p ON p.id = d.project_id${where}`,
        )
        .all(...params) as Array<{
        id: string;
        project_id: string;
        folder: string;
        title: string;
        summary: string;
        takeaway: string;
        comments_json: string;
        archived_at: string | null;
        updated_at: string;
        html_bytes: number;
      }>;

      const cachedByDocId = new Map<string, CachedDocumentText>();
      const missingMetaById = new Map<string, { updatedAt: string; htmlBytes: number }>();
      for (const row of docRows) {
        const htmlBytes = Number(row.html_bytes ?? 0);
        const hit = this.documentTextCache.get(row.id, row.updated_at, htmlBytes);
        if (hit) {
          cachedByDocId.set(row.id, hit);
        } else {
          missingMetaById.set(row.id, { updatedAt: row.updated_at, htmlBytes });
        }
      }

      if (missingMetaById.size > 0) {
        const missingIds = [...missingMetaById.keys()];
        const BATCH_SIZE = 200;
        for (let offset = 0; offset < missingIds.length; offset += BATCH_SIZE) {
          const batch = missingIds.slice(offset, offset + BATCH_SIZE);
          const placeholders = batch.map(() => '?').join(', ');
          const htmlRows = this.db
            .prepare(`SELECT id, html FROM documents WHERE id IN (${placeholders})`)
            .all(...batch) as Array<{ id: string; html: string }>;
          for (const hRow of htmlRows) {
            const meta = missingMetaById.get(hRow.id);
            if (!meta) continue;
            cachedByDocId.set(
              hRow.id,
              this.documentTextCache.set(hRow.id, meta.updatedAt, meta.htmlBytes, hRow.html),
            );
          }
        }
      }

      for (const row of docRows) {
        const cached = cachedByDocId.get(row.id);
        const comments =
          row.comments_json === '[]'
            ? []
            : safeJsonParse<DocumentComment[]>(row.comments_json, []).map((c) => c.body);
        documents.push({
          id: row.id,
          projectId: row.project_id,
          folder: row.folder,
          title: row.title,
          summary: row.summary,
          takeaway: row.takeaway,
          visibleText: cached?.text ?? '',
          visibleTextLower: cached?.textLower ?? '',
          comments,
          ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
          updatedAt: row.updated_at,
        });
      }
    }

    const items: SearchableItem[] = [];
    if (kindSet.has('item')) {
      const clauses: string[] = [];
      const params: string[] = [];
      if (filterProjectId) {
        clauses.push('i.project_id = ?');
        params.push(filterProjectId);
      }
      if (!includeArchived) {
        clauses.push('i.archived_at IS NULL');
        clauses.push('p.archived_at IS NULL');
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';

      const itemRows = this.db
        .prepare(
          `SELECT i.id, i.project_id, i.title, i.status, i.summary, i.done_when, i.outcomes_json, i.assignee, i.reviewer, i.reviewers_json, i.archived_at, i.updated_at
           FROM items i
           INNER JOIN projects p ON p.id = i.project_id${where}`,
        )
        .all(...params) as Array<{
        id: string;
        project_id: string;
        title: string;
        status: string;
        summary: string;
        done_when: string | null;
        outcomes_json: string;
        assignee: string | null;
        reviewer: string | null;
        reviewers_json: string | null;
        archived_at: string | null;
        updated_at: string;
      }>;

      const commentsByItemId = new Map<string, string[]>();
      if (itemRows.length > 0) {
        const commentRows = this.db
          .prepare(
            `SELECT ic.item_id, ic.body
             FROM item_comments ic
             INNER JOIN items i ON i.id = ic.item_id
             INNER JOIN projects p ON p.id = i.project_id${where}
             ORDER BY ic.created_at ASC, ic.rowid ASC`,
          )
          .all(...params) as Array<{ item_id: string; body: string }>;
        for (const c of commentRows) {
          const list = commentsByItemId.get(c.item_id);
          if (list) list.push(c.body);
          else commentsByItemId.set(c.item_id, [c.body]);
        }
      }

      for (const row of itemRows) {
        items.push({
          id: row.id,
          projectId: row.project_id,
          title: row.title,
          status: row.status,
          summary: row.summary,
          ...(row.done_when ? { doneWhen: row.done_when } : {}),
          outcomes: row.outcomes_json === '[]' ? [] : safeJsonParse<string[]>(row.outcomes_json, []),
          ...(row.assignee ? { assignee: row.assignee } : {}),
          reviewers:
            !row.reviewers_json && !row.reviewer
              ? []
              : parseReviewers(row.reviewers_json, row.reviewer),
          comments: commentsByItemId.get(row.id) ?? [],
          ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
          updatedAt: row.updated_at,
        });
      }
    }

    const decisions: SearchableDecision[] = [];
    if (kindSet.has('decision')) {
      const clauses: string[] = [];
      const params: string[] = [];
      if (filterProjectId) {
        clauses.push('d.project_id = ?');
        params.push(filterProjectId);
      }
      if (!includeArchived) {
        clauses.push('p.archived_at IS NULL');
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const decRows = this.db
        .prepare(
          `SELECT d.id, d.project_id, d.title, d.status, d.context, d.options_json, d.owner_note, d.comments_json, d.updated_at
           FROM decisions d
           INNER JOIN projects p ON p.id = d.project_id${where}`,
        )
        .all(...params) as Array<{
        id: string;
        project_id: string;
        title: string;
        status: string;
        context: string;
        options_json: string;
        owner_note: string | null;
        comments_json: string | null;
        updated_at: string;
      }>;
      for (const row of decRows) {
        const options = safeJsonParse<DecisionOption[]>(row.options_json, []).map((o) => ({
          label: o.label,
          summary: o.summary,
          ...(o.tradeoff ? { tradeoff: o.tradeoff } : {}),
        }));
        const comments = safeJsonParse<DecisionComment[]>(row.comments_json ?? null, []).map(
          (c) => c.body,
        );
        decisions.push({
          id: row.id,
          projectId: row.project_id,
          title: row.title,
          status: row.status,
          context: row.context,
          ...(row.owner_note ? { ownerNote: row.owner_note } : {}),
          options,
          comments,
          updatedAt: row.updated_at,
        });
      }
    }

    const files: SearchableFile[] = [];
    if (kindSet.has('file')) {
      const clauses: string[] = [];
      const params: string[] = [];
      if (filterProjectId) {
        clauses.push('f.project_id = ?');
        params.push(filterProjectId);
      }
      if (!includeArchived) {
        clauses.push('p.archived_at IS NULL');
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const fileRows = this.db
        .prepare(
          `SELECT f.id, f.project_id, f.name, f.folder, f.file_type, f.mime_type, f.location, f.summary, f.preview_sections_json, f.updated_at
           FROM files f
           INNER JOIN projects p ON p.id = f.project_id${where}`,
        )
        .all(...params) as Array<{
        id: string;
        project_id: string;
        name: string;
        folder: string;
        file_type: string;
        mime_type: string | null;
        location: string | null;
        summary: string;
        preview_sections_json: string;
        updated_at: string;
      }>;
      for (const row of fileRows) {
        const sections = safeJsonParse<FilePreviewSection[]>(row.preview_sections_json, []);
        const previewTexts: string[] = [];
        for (const section of sections) {
          if (section.heading) previewTexts.push(section.heading);
          for (const r of section.rows ?? []) {
            const line = [r.label, r.value, r.badge].filter(Boolean).join(' ');
            if (line) previewTexts.push(line);
          }
        }
        files.push({
          id: row.id,
          projectId: row.project_id,
          name: row.name,
          folder: row.folder,
          fileType: row.file_type,
          ...(row.mime_type ? { mimeType: row.mime_type } : {}),
          ...(row.location ? { location: row.location } : {}),
          summary: row.summary,
          previewTexts,
          updatedAt: row.updated_at,
        });
      }
    }

    const corpus: SearchableCorpus = {
      projectMetaById,
      projects,
      documents,
      items,
      decisions,
      files,
    };

    return searchWorkspaceCorpus(corpus, {
      ...input,
      includeArchived,
      limit,
    });
  }

  // ── MCP & API Mutations ────────────────────────────────────────────────────

  private resolveValidParentProjectIdInTx(
    projectId: string,
    parentRef: string | null,
  ): string | null {
    if (parentRef === null) return null;
    const parentRow = this.db
      .prepare('SELECT id, name, parent_project_id FROM projects WHERE id = ? OR slug = ? LIMIT 1')
      .get(parentRef, parentRef) as
      { id: string; name: string; parent_project_id: string | null } | undefined;
    if (!parentRow) {
      throw new PharosStoreError(`Parent project not found: ${parentRef}`, 404);
    }
    if (parentRow.id === projectId) {
      throw new PharosStoreError('A project cannot be its own parent', 400);
    }
    if (parentRow.parent_project_id) {
      throw new PharosStoreError(
        `Subprojects cannot be nested deeper than 1 level ("${parentRow.name}" is already a subproject)`,
        400,
      );
    }
    const childCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM projects WHERE parent_project_id = ?')
      .get(projectId) as { cnt: number };
    if (Number(childCountRow.cnt) > 0) {
      throw new PharosStoreError(
        `Cannot make this project a subproject because it already has ${childCountRow.cnt} subproject(s) (max depth is 1)`,
        400,
      );
    }
    return parentRow.id;
  }

  upsertProgress(rawInput: UpsertProgressInput, context?: { grantId?: string }) {
    const input = UpsertProgressInputSchema.parse(rawInput);
    const now = nowIso();
    const callerGrantId = context?.grantId?.trim() || null;

    return this.withTransaction(() => {
      const existing = input.project.id
        ? (this.db.prepare('SELECT * FROM projects WHERE id = ?').get(input.project.id) as
            RawProjectRow | undefined)
        : input.project.slug
          ? (this.db.prepare('SELECT * FROM projects WHERE slug = ?').get(input.project.slug) as
              RawProjectRow | undefined)
          : undefined;

      if (!existing && (!input.project.name || !input.project.summary)) {
        throw new PharosStoreError(
          'New projects require both project.name and project.summary',
          400,
        );
      }

      // Suggesting is not progress, so on its own it leaves the project's date alone.
      const { project: projectInput, suggestTidy, ...rest } = input;
      const tidyOnly =
        Boolean(existing && suggestTidy) &&
        Object.values(rest).every((v) => v === undefined) &&
        Object.entries(projectInput).every(([k, v]) => k === 'id' || k === 'slug' || v === undefined);

      const projectId = existing?.id ?? input.project.id ?? makeId('prj');
      const projectName = input.project.name ?? existing!.name;
      const projectSummary = input.project.summary ?? existing!.summary;
      const baseSlug = input.project.slug ?? existing?.slug ?? slugify(projectName);

      // Ensure slug uniqueness for new projects
      let slug = baseSlug;
      if (!existing) {
        const collision = this.db.prepare('SELECT id FROM projects WHERE slug = ?').get(slug);
        if (collision) slug = `${baseSlug}-${projectId.slice(-4)}`;
      }

      const category = input.project.category ?? existing?.category ?? 'General';
      const status = input.project.status ?? existing?.status ?? 'on_track';
      const accent = input.project.accent ?? existing?.accent ?? 'blue';
      const icon = input.project.icon !== undefined ? input.project.icon : (existing?.icon ?? null);
      const parentProjectId =
        input.project.parentProjectId !== undefined
          ? this.resolveValidParentProjectIdInTx(projectId, input.project.parentProjectId)
          : (existing?.parent_project_id ?? null);
      const goal = input.project.goal ?? existing?.goal ?? projectSummary;
      const currentStageId =
        input.project.currentStageId !== undefined
          ? input.project.currentStageId
          : (existing?.current_stage_id ?? null);
      const isSample =
        input.project.isSample !== undefined
          ? input.project.isSample
            ? 1
            : 0
          : (existing?.is_sample ?? 0);

      const nextSortOrder = existing
        ? Number(existing.sort_order ?? 0)
        : this.nextProjectSortOrderInTx();

      this.db
        .prepare(
          `INSERT INTO projects (id, name, slug, category, summary, goal, status, accent, icon, parent_project_id, sort_order, current_stage_id, is_sample, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             slug = excluded.slug,
             category = excluded.category,
             summary = excluded.summary,
             goal = excluded.goal,
             status = excluded.status,
             accent = excluded.accent,
             icon = excluded.icon,
             parent_project_id = excluded.parent_project_id,
             current_stage_id = excluded.current_stage_id,
             is_sample = excluded.is_sample,
             updated_at = excluded.updated_at`,
        )
        .run(
          projectId,
          projectName,
          slug,
          category,
          projectSummary,
          goal,
          status,
          accent,
          icon,
          parentProjectId,
          nextSortOrder,
          currentStageId,
          isSample,
          tidyOnly ? existing!.updated_at : now,
        );

      if (input.deployments && input.deployments.length > 0) {
        const prevDeps = this.parseDeploymentsJson(existing?.deployments_json);
        const mergedDeps = this.mergeDeploymentsList(prevDeps, input.deployments, now);
        this.db
          .prepare('UPDATE projects SET deployments_json = ?, updated_at = ? WHERE id = ?')
          .run(mergedDeps.length > 0 ? JSON.stringify(mergedDeps) : null, now, projectId);
      }

      const upsertedStageIds: string[] = [];
      let autoActiveStageId: string | null = null;
      if (input.stages) {
        const findStage = this.db.prepare('SELECT * FROM stages WHERE id = ?');
        const stmt = this.db.prepare(`
          INSERT INTO stages (id, project_id, title, sort_order, status, summary, target_date, version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            sort_order = excluded.sort_order,
            status = excluded.status,
            summary = excluded.summary,
            target_date = excluded.target_date,
            version = excluded.version
        `);
        for (const s of input.stages) {
          const stageId = s.id ?? makeId('stg');
          const prevStage = s.id ? (findStage.get(s.id) as RawStageRow | undefined) : undefined;
          if (prevStage && prevStage.project_id !== projectId) {
            throw new PharosStoreError(`Stage "${stageId}" belongs to a different project`, 409);
          }
          const targetDate =
            s.targetDate !== undefined ? s.targetDate : (prevStage?.target_date ?? null);
          const version =
            s.version === null
              ? null
              : s.version !== undefined
                ? s.version
                : (prevStage?.version ?? null);
          stmt.run(stageId, projectId, s.title, s.order, s.status, s.summary, targetDate, version);
          upsertedStageIds.push(stageId);
          if (s.status === 'active' && !autoActiveStageId) {
            autoActiveStageId = stageId;
          }
        }
        if (
          input.project.currentStageId === undefined &&
          !existing?.current_stage_id &&
          autoActiveStageId
        ) {
          this.db
            .prepare('UPDATE projects SET current_stage_id = ? WHERE id = ?')
            .run(autoActiveStageId, projectId);
        }
      }
      if (input.project.currentStageId !== undefined && input.project.currentStageId !== null) {
        this.assertStageOwnedByProjectInTx(input.project.currentStageId, projectId);
      }

      const upsertedItemIds: string[] = [];
      const findItem = this.db.prepare('SELECT * FROM items WHERE id = ?');
      const insItemComment = this.db.prepare(`
        INSERT INTO item_comments (id, item_id, author, recipient, body, requires_ack, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      if (input.items) {
        // Stored review policy, read inside this write transaction so one call sees one mode.
        const soloReview = this.readWorkspaceReviewModeRow().reviewMode === 'solo';
        const upsertItemStmt = this.db.prepare(`
          INSERT INTO items (id, project_id, stage_id, title, kind, status, due_date, summary, done_when, outcomes_json, depends_on_json, related_docs_json, evidence_json, claimed_by, claimed_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            stage_id = excluded.stage_id,
            title = excluded.title,
            kind = excluded.kind,
            status = excluded.status,
            due_date = excluded.due_date,
            summary = excluded.summary,
            done_when = excluded.done_when,
            outcomes_json = excluded.outcomes_json,
            depends_on_json = excluded.depends_on_json,
            related_docs_json = excluded.related_docs_json,
            evidence_json = excluded.evidence_json,
            claimed_by = excluded.claimed_by,
            claimed_at = excluded.claimed_at,
            updated_at = excluded.updated_at
        `);
        const claimExistingStmt = this.db.prepare(`
          UPDATE items SET
            stage_id = ?,
            title = ?,
            kind = ?,
            status = 'in_progress',
            due_date = ?,
            summary = ?,
            done_when = ?,
            outcomes_json = ?,
            depends_on_json = ?,
            related_docs_json = ?,
            evidence_json = ?,
            claimed_by = ?,
            claimed_at = ?,
            updated_at = ?
          WHERE id = ? AND (claimed_by IS NULL OR claimed_by = ?)
        `);
        const releaseExistingStmt = this.db.prepare(`
          UPDATE items SET
            stage_id = ?,
            title = ?,
            kind = ?,
            status = ?,
            due_date = ?,
            summary = ?,
            done_when = ?,
            outcomes_json = ?,
            depends_on_json = ?,
            related_docs_json = ?,
            evidence_json = ?,
            claimed_by = NULL,
            claimed_at = NULL,
            updated_at = ?
          WHERE id = ? AND claimed_by = ?
        `);
        // Who, priority and when: only fields sent change; the times follow the status
        const setTaskFieldsStmt = this.db.prepare(`
          UPDATE items SET
            assignee = ?,
            reviewer = ?,
            reviewers_json = ?,
            review_policy = ?,
            review_confirmations_json = ?,
            priority = ?,
            created_by = ?,
            created_at = ?,
            started_at = ?,
            done_at = ?
          WHERE id = ?
        `);
        // Grant provenance and review spec version are written apart from the larger statements.
        const setGrantFieldsStmt = this.db.prepare(`
          UPDATE items SET
            claimed_by_grant_id = ?,
            last_mutated_by_grant_id = ?,
            review_spec_version = ?,
            review_confirmations_json = ?
          WHERE id = ?
        `);
        const seenItems = new Map<string, ProgressItem>();
        for (const item of input.items) {
          if (item.claim && item.release) {
            throw new PharosStoreError(
              `Cannot both claim and release item "${item.id ?? item.title}" in one call`,
              400,
            );
          }
          if (item.confirmReview && item.revokeReview) {
            throw new PharosStoreError(
              `Cannot both confirmReview and revokeReview for item "${item.id ?? item.title}" in one call`,
              400,
            );
          }
          const itemId = item.id ?? makeId('itm');
          const prevItem = item.id ? (findItem.get(item.id) as RawItemRow | undefined) : undefined;
          if (prevItem && prevItem.project_id !== projectId) {
            throw new PharosStoreError(`Item "${itemId}" belongs to a different project`, 409);
          }
          // A second entry must not reopen, unassign or release the same row around a claim
          // or combine a review confirmation with any other update for the same task.
          const earlier = seenItems.get(itemId);
          if (earlier && (earlier.claim || item.claim)) {
            throw new PharosStoreError(
              `Cannot update item "${itemId}" twice in a batch that claims it.`,
              409,
              'CLAIM_CONFLICT',
            );
          }
          if (earlier && (earlier.confirmReview || item.confirmReview)) {
            throw reviewGateBlocked(
              `Cannot update item "${itemId}" twice in a batch that confirms its review.`,
            );
          }
          seenItems.set(itemId, item);
          const { assignee: finalAssignee, takeoverFrom } = resolveItemAssignment(itemId, prevItem, item);
          if (item.claim && item.confirmReview) {
            throw reviewGateBlocked(
              `Cannot claim item "${item.id ?? item.title}" and confirm its review in the same call`,
            );
          }
          if (item.release) {
            if (!prevItem?.claimed_by) {
              throw new PharosStoreError(
                `Cannot release item "${itemId}": it is not currently claimed`,
                409,
                'CLAIM_CONFLICT',
              );
            }
            if (prevItem.claimed_by !== item.release.agent) {
              throw new PharosStoreError(
                `Cannot release item "${itemId}": held by ${prevItem.claimed_by} since ${prevItem.claimed_at ?? 'unknown time'}`,
                409,
                'CLAIM_CONFLICT',
              );
            }
          }
          if (item.confirmReview && !prevItem) {
            throw new PharosStoreError(
              `Cannot confirm review while creating task "${item.title}"; review and confirm after the task exists.`,
              400,
            );
          }
          if (item.revokeReview && !prevItem) {
            throw new PharosStoreError(
              `Cannot revoke review on unknown task "${item.title}".`,
              400,
            );
          }
          const stageId = item.stageId !== undefined ? item.stageId : (prevItem?.stage_id ?? null);
          if (item.stageId !== undefined && item.stageId !== null) {
            this.assertStageOwnedByProjectInTx(item.stageId, projectId);
          }
          const dueDate = item.dueDate !== undefined ? item.dueDate : (prevItem?.due_date ?? null);
          const doneWhen =
            item.doneWhen !== undefined
              ? item.doneWhen.trim() || null
              : (prevItem?.done_when ?? null);
          const isNewOrConvertedAction =
            item.kind === 'action' && (!prevItem || prevItem.kind !== 'action');
          if (isNewOrConvertedAction && !doneWhen) {
            throw new PharosStoreError(
              `Action task "${item.title}" must include a non-empty doneWhen criterion.`,
              400,
            );
          }
          const finalClaimedBy = item.claim
            ? item.claim.agent
            : item.release
              ? null
              : item.status === 'done'
                ? null
                : (prevItem?.claimed_by ?? null);
          // reviewers wins over the older one-name reviewer; null or [] clears on non-action items
          const sentReviewers: string[] | null | undefined =
            item.reviewers !== undefined
              ? item.reviewers
              : item.reviewer !== undefined
                ? item.reviewer === null
                  ? null
                  : [item.reviewer]
                : undefined;
          const prevReviewers = prevItem
            ? parseReviewers(prevItem.reviewers_json, prevItem.reviewer)
            : [];
          const reviewers =
            sentReviewers !== undefined ? uniqueNames(sentReviewers ?? []) : prevReviewers;
          if (reviewers.some((r) => isSpoofedOwnerLookalike(r))) {
            throw new PharosStoreError(
              `Task "${item.title}" cannot list a spoofed owner alias in reviewers; use the exact string "owner" to assign the owner as a reviewer.`,
              400,
            );
          }
          if (item.assignee && isSpoofedOwnerLookalike(item.assignee)) {
            throw new PharosStoreError(
              `Task "${item.title}" cannot use a spoofed owner alias in assignee; use the exact string "owner" or an agent name.`,
              400,
            );
          }
          const hasPeerReviewer = reviewers.some((r) => !isReservedOwnerIdentity(r));
          // Strict: an independent agent/peer reviewer besides "owner". Solo: any listed reviewer,
          // so "owner" alone passes; an empty list never does. Rows already stored are not
          // re-checked, so switching the mode leaves existing tasks as they are.
          const hasRequiredReviewer = soloReview ? reviewers.length > 0 : hasPeerReviewer;
          if (isNewOrConvertedAction && !hasRequiredReviewer) {
            throw new PharosStoreError(
              soloReview
                ? `Action task "${item.title}" must list at least one reviewer in reviewers (this workspace is in Solo review mode, so ["owner"] is accepted; reviewers cannot be empty).`
                : `Action task "${item.title}" must include at least one independent agent/peer reviewer in reviewers (not empty and not only "owner").${
                    reviewers.length > 0
                      ? ' This workspace is in Strict review mode; only the owner can switch Review policy to Solo in Pharos Settings to accept owner-only review.'
                      : ''
                  }`,
              400,
            );
          }
          if (
            prevItem &&
            (item.kind === 'action' || prevItem.kind === 'action') &&
            sentReviewers !== undefined &&
            !hasRequiredReviewer
          ) {
            throw reviewGateBlocked(
              soloReview
                ? `Action task "${item.title}" must keep at least one reviewer (this workspace is in Solo review mode, so ["owner"] is accepted; reviewers cannot be cleared).`
                : `Action task "${item.title}" must keep at least one independent agent/peer reviewer (cannot clear reviewers or leave only "owner").`,
            );
          }
          const reviewerTouchedOrNew =
            !prevItem ||
            sentReviewers !== undefined ||
            item.assignee !== undefined ||
            item.claim !== undefined;
          if (reviewerTouchedOrNew) {
            // Claimants cannot remove themselves from the review list in the same update.
            if (
              finalClaimedBy &&
              (reviewers.some((r) => agentMatchesIdentity(r, finalClaimedBy)) ||
                (item.claim && sentReviewers !== undefined &&
                  prevReviewers.some((r) => agentMatchesIdentity(r, finalClaimedBy))))
            ) {
              throw reviewGateBlocked(
                `Task "${item.title}" cannot list active claimant "${finalClaimedBy}" as a reviewer; choose an independent reviewer.`,
              );
            }
            if (finalAssignee && reviewers.some((r) => agentMatchesIdentity(r, finalAssignee))) {
              throw reviewGateBlocked(
                `Task "${item.title}" cannot list assignee "${finalAssignee}" as a reviewer; choose an independent reviewer.`,
              );
            }
          }

          const finalStatus = item.claim ? 'in_progress' : item.status;
          const prevReviewPolicy = parseReviewPolicy(prevItem?.review_policy);
          const prevConfirmations = prevItem
            ? parseReviewConfirmations(prevItem.review_confirmations_json, prevReviewers)
            : [];
          const wasAlreadyDone = prevItem?.status === 'done';
          const prevReviewerLowerSet = new Set(prevReviewers.map((r) => r.trim().toLowerCase()));
          const nextReviewerLowerSet = new Set(reviewers.map((r) => r.trim().toLowerCase()));
          const sameReviewerSet =
            prevReviewerLowerSet.size === nextReviewerLowerSet.size &&
            [...prevReviewerLowerSet].every((r) => nextReviewerLowerSet.has(r));

          if (item.confirmReview && !sameReviewerSet) {
            throw reviewGateBlocked(
              `Cannot modify reviewers and confirm review in the same update for task "${item.title}".`,
            );
          }
          if (prevReviewPolicy === 'all' && item.reviewPolicy === 'any') {
            throw reviewGateBlocked(
              `Cannot relax reviewPolicy from "all" to "any" via agent upsert_progress on task "${item.title}"; only the owner can relax a review policy in the Pharos UI.`,
            );
          }
          if (finalStatus === 'done' && !wasAlreadyDone && prevItem && !sameReviewerSet) {
            throw reviewGateBlocked(
              `Cannot modify reviewers while marking task "${item.title}" done.`,
            );
          }
          if (prevReviewers.length > 0 && !sameReviewerSet && prevItem) {
            const nextReviewerSet = new Set(reviewers.map((r) => r.trim().toLowerCase()));
            const confirmedSet = new Set(
              prevConfirmations.map((c) => c.reviewer.trim().toLowerCase()),
            );
            const removedPending = prevReviewers.filter((r) => {
              const lower = r.trim().toLowerCase();
              return !nextReviewerSet.has(lower) && !confirmedSet.has(lower);
            });
            const effectivePrevReviewPolicy = prevReviewPolicy ?? 'any';
            if (effectivePrevReviewPolicy === 'all' && removedPending.length > 0) {
              throw reviewGateBlocked(
                `Cannot remove unconfirmed reviewer(s) (${removedPending.join(', ')}) from an "all"-reviewers task "${item.title}" via agent upsert_progress.`,
              );
            }
            if (
              effectivePrevReviewPolicy === 'any' &&
              prevItem.status === 'in_progress' &&
              reviewers.length === 0 &&
              removedPending.length > 0
            ) {
              throw reviewGateBlocked(
                `Cannot clear unconfirmed reviewer(s) (${removedPending.join(', ')}) on in-progress task "${item.title}" via agent upsert_progress.`,
              );
            }
          }

          const finalReviewPolicy: ReviewPolicy | undefined =
            reviewers.length > 0
              ? (item.reviewPolicy ?? prevReviewPolicy)
              : undefined;
          // Reopening a completed task clears prior approvals so reworked output receives fresh confirmation
          const reopenedFromDone = wasAlreadyDone && finalStatus !== 'done';
          // Revision binding: a confirmation covers one version of the task's acceptance text.
          // Changing summary or doneWhen (or reopening) bumps the version and clears approvals.
          const prevSpecVersion = normalizeSpecVersion(prevItem?.review_spec_version);
          const staysDone = wasAlreadyDone && finalStatus === 'done';
          const doneWhenChanged =
            prevItem !== undefined &&
            (doneWhen?.trim() || null) !== (prevItem.done_when?.trim() || null);
          const titleChanged =
            prevItem !== undefined && item.title.trim() !== (prevItem.title ?? '').trim();
          const outcomesChanged =
            prevItem !== undefined &&
            item.outcomes !== undefined &&
            JSON.stringify(item.outcomes) !==
              JSON.stringify(safeJsonParse<unknown>(prevItem.outcomes_json ?? '[]', []));
          // A reviewer approves the task as it stands: no spec/content edit rides along with it.
          if (
            item.confirmReview &&
            (doneWhenChanged || outcomesChanged || titleChanged || item.claim || reopenedFromDone)
          ) {
            throw reviewGateBlocked(
              'Cannot modify task acceptance criteria, title, outcomes, or claim in the same call as confirmReview; update the task first, then ask an independent reviewer to confirm.',
            );
          }
          // Review-only: confirm/revoke with no claim, release, content edit or reopen. Its required
          // `summary` is not a spec edit and the stored summary is kept as it was.
          const isReviewOnlyCall =
            Boolean(item.confirmReview || item.revokeReview) &&
            !item.claim &&
            !item.release &&
            !doneWhenChanged &&
            !outcomesChanged &&
            !titleChanged &&
            !reopenedFromDone;
          const effectiveSummary =
            isReviewOnlyCall && prevItem ? (prevItem.summary ?? item.summary) : item.summary;
          // `summary` is required on every write and doubles as the progress/outcome note, so it
          // only counts while the task stays open; the call that marks the task done may reword
          // it freely. `doneWhen` counts on every call, including edits to a task that stays done,
          // so acceptance text cannot be rewritten under an earlier approval.
          const summaryChanged =
            prevItem !== undefined &&
            !isReviewOnlyCall &&
            effectiveSummary.trim() !== (prevItem.summary ?? '').trim();
          const specChanged =
            doneWhenChanged || (!staysDone && summaryChanged && finalStatus !== 'done');
          const nextSpecVersion =
            prevItem && (specChanged || reopenedFromDone) ? prevSpecVersion + 1 : prevSpecVersion;
          const confirmationMeta =
            reopenedFromDone || specChanged
              ? new Map<string, ReviewConfirmationMeta>()
              : parseReviewConfirmationMeta(prevItem?.review_confirmations_json);
          let reviewConfirmations =
            reopenedFromDone || specChanged
              ? []
              : parseReviewConfirmations(prevItem?.review_confirmations_json, reviewers).filter(
                  (c) =>
                    confirmationSpecVersion(
                      confirmationMeta.get(c.reviewer.trim().toLowerCase()),
                    ) >= prevSpecVersion,
                );

          if (item.confirmReview) {
            const reviewerInput = item.confirmReview.reviewer.trim();
            const reviewerLower = reviewerInput.toLowerCase();
            if (isReservedOwnerIdentity(reviewerInput)) {
              throw new PharosStoreError(
                `Owner review confirmation on task "${item.title}" can only be recorded by the owner in the Pharos UI (POST /api/items/:id/review).`,
                400,
              );
            }
            const canonicalReviewer = reviewers.find(
              (r) => r.trim().toLowerCase() === reviewerLower,
            );
            if (!canonicalReviewer) {
              throw reviewGateBlocked(
                `Reviewer "${reviewerInput}" is not listed in reviewers for task "${item.title}".`,
              );
            }
            if (
              agentMatchesIdentity(finalAssignee, reviewerInput) ||
              agentMatchesIdentity(prevItem?.assignee, reviewerInput)
            ) {
              throw reviewGateBlocked(
                `Assignee "${finalAssignee ?? prevItem?.assignee}" cannot confirm their own review on task "${item.title}".`,
              );
            }
            if (
              agentMatchesIdentity(finalClaimedBy, reviewerInput) ||
              agentMatchesIdentity(prevItem?.claimed_by, reviewerInput)
            ) {
              throw reviewGateBlocked(
                `Active claimant "${finalClaimedBy ?? prevItem?.claimed_by}" cannot confirm their own review on task "${item.title}".`,
              );
            }
            if (item.release && agentMatchesIdentity(item.release.agent, reviewerInput)) {
              throw reviewGateBlocked(
                `Releasing worker "${item.release.agent}" cannot confirm their own review on task "${item.title}".`,
              );
            }
            // Cross-grant self-review: the same Edge grant cannot work on a task and then approve it
            // under a different agent name.
            if (
              callerGrantId &&
              (callerGrantId === prevItem?.claimed_by_grant_id ||
                callerGrantId === prevItem?.last_mutated_by_grant_id)
            ) {
              throw reviewGateBlocked(
                `The grant that claimed or last changed task "${item.title}" cannot confirm its review, even under another agent name; ask an independent reviewer.`,
              );
            }
            // One grant fills at most one reviewer slot: renaming a grant cannot count it twice.
            if (callerGrantId) {
              const sharedSlot = reviewConfirmations.find((c) => {
                const otherReviewer = c.reviewer.trim().toLowerCase();
                return (
                  otherReviewer !== reviewerLower &&
                  confirmationMeta.get(otherReviewer)?.grantId === callerGrantId
                );
              });
              if (sharedSlot) {
                throw reviewGateBlocked(
                  "This connection grant has already confirmed another reviewer slot on this task; reviewPolicy 'all' requires distinct independent reviewer grants.",
                );
              }
            }
            confirmationMeta.set(reviewerLower, {
              ...(callerGrantId ? { grantId: callerGrantId } : {}),
              specVersion: nextSpecVersion,
            });
            reviewConfirmations = [
              ...reviewConfirmations.filter(
                (c) => c.reviewer.trim().toLowerCase() !== reviewerLower,
              ),
              {
                reviewer: canonicalReviewer,
                confirmedAt: now,
                ...(item.confirmReview.note ? { note: item.confirmReview.note } : {}),
              },
            ];
          } else if (item.revokeReview) {
            const reviewerInput = item.revokeReview.reviewer.trim();
            const reviewerLower = reviewerInput.toLowerCase();
            if (isReservedOwnerIdentity(reviewerInput)) {
              throw new PharosStoreError(
                `Owner review confirmation on task "${item.title}" can only be withdrawn by the owner in the Pharos UI (POST /api/items/:id/review).`,
                400,
              );
            }
            if (!reviewers.some((r) => r.trim().toLowerCase() === reviewerLower)) {
              throw reviewGateBlocked(
                `Reviewer "${reviewerInput}" is not listed in reviewers for task "${item.title}".`,
              );
            }
            if (finalStatus === 'done') {
              throw reviewGateBlocked(
                `Cannot revoke review confirmation on done task "${item.title}"; reopen the task first.`,
              );
            }
            const hadConfirmation = reviewConfirmations.some(
              (c) => c.reviewer.trim().toLowerCase() === reviewerLower,
            );
            if (!hadConfirmation) {
              throw reviewGateBlocked(
                `Reviewer "${reviewerInput}" has no recorded review confirmation to revoke on task "${item.title}".`,
              );
            }
            reviewConfirmations = reviewConfirmations.filter(
              (c) => c.reviewer.trim().toLowerCase() !== reviewerLower,
            );
            confirmationMeta.delete(reviewerLower);
          }

          const reviewGate = evaluateItemReviewGate({
            reviewers,
            reviewPolicy: finalReviewPolicy,
            reviewConfirmations,
          });
          // Only grandfather pre-existing unconfirmed legacy done tasks when review requirements are unchanged
          const prevGateWasLegacyUnconfirmedDone =
            wasAlreadyDone &&
            prevReviewers.length > 0 &&
            prevConfirmations.length === 0 &&
            prevReviewPolicy === undefined;
          const isLegacyDoneMetadataEdit =
            prevGateWasLegacyUnconfirmedDone &&
            sameReviewerSet &&
            item.reviewPolicy === undefined &&
            !item.revokeReview;
          if (
            staysDone &&
            doneWhenChanged &&
            prevConfirmations.length > 0 &&
            reviewGate.required &&
            !isLegacyDoneMetadataEdit
          ) {
            throw reviewGateBlocked(
              `Cannot change doneWhen on done task "${item.title}" under its earlier review approval; reopen the task, update doneWhen, and ask reviewers to confirm again.`,
            );
          }
          if (
            finalStatus === 'done' &&
            reviewGate.required &&
            !reviewGate.satisfied &&
            !isLegacyDoneMetadataEdit
          ) {
            const confirmedText =
              reviewGate.confirmedReviewers.length > 0
                ? reviewGate.confirmedReviewers.join(', ')
                : 'none';
            const pendingText = reviewGate.pendingReviewers.join(', ');
            const requirement =
              reviewGate.policy === 'all'
                ? `requires all listed reviewers to confirm before marking done (confirmed: ${confirmedText}; pending: ${pendingText})`
                : `requires at least one listed reviewer to confirm before marking done (reviewers: ${pendingText})`;
            throw reviewGateBlocked(
              `Cannot mark task "${item.title}" done: ${requirement}. Record confirmation via confirmReview (or Confirm review in the Pharos UI for owner).`,
            );
          }
          const outcomesJson =
            item.outcomes !== undefined
              ? JSON.stringify(item.outcomes)
              : (prevItem?.outcomes_json ?? '[]');
          const dependsJson =
            item.dependsOnItemIds !== undefined
              ? JSON.stringify(item.dependsOnItemIds)
              : (prevItem?.depends_on_json ?? '[]');
          const relatedDocsJson =
            item.relatedDocumentIds !== undefined
              ? JSON.stringify(item.relatedDocumentIds)
              : (prevItem?.related_docs_json ?? '[]');
          const evidenceJson =
            item.evidenceFileIds !== undefined
              ? JSON.stringify(item.evidenceFileIds)
              : (prevItem?.evidence_json ?? '[]');

          if (item.claim) {
            const agent = item.claim.agent;
            if (prevItem) {
              const claimedAt =
                prevItem.claimed_by === agent && prevItem.claimed_at ? prevItem.claimed_at : now;
              const result = claimExistingStmt.run(
                stageId,
                item.title,
                item.kind,
                dueDate,
                effectiveSummary,
                doneWhen,
                outcomesJson,
                dependsJson,
                relatedDocsJson,
                evidenceJson,
                agent,
                claimedAt,
                now,
                itemId,
                agent,
              );
              if (Number(result.changes) === 0) {
                const current = findItem.get(itemId) as RawItemRow | undefined;
                throw new PharosStoreError(
                  `Item "${itemId}" is already claimed by ${current?.claimed_by ?? 'another agent'} since ${current?.claimed_at ?? 'unknown time'}`,
                  409,
                  'CLAIM_CONFLICT',
                );
              }
            } else {
              upsertItemStmt.run(
                itemId,
                projectId,
                stageId,
                item.title,
                item.kind,
                'in_progress',
                dueDate,
                effectiveSummary,
                doneWhen,
                outcomesJson,
                dependsJson,
                relatedDocsJson,
                evidenceJson,
                agent,
                now,
                now,
              );
            }
          } else if (item.release) {
            const agent = item.release.agent;
            const result = releaseExistingStmt.run(
              stageId,
              item.title,
              item.kind,
              item.status,
              dueDate,
              effectiveSummary,
              doneWhen,
              outcomesJson,
              dependsJson,
              relatedDocsJson,
              evidenceJson,
              now,
              itemId,
              agent,
            );
            if (Number(result.changes) === 0) {
              const current = findItem.get(itemId) as RawItemRow | undefined;
              throw new PharosStoreError(
                `Cannot release item "${itemId}": held by ${current?.claimed_by ?? 'another agent'} since ${current?.claimed_at ?? 'unknown time'}`,
                409,
                'CLAIM_CONFLICT',
              );
            }
          } else {
            const claimedBy = item.status === 'done' ? null : (prevItem?.claimed_by ?? null);
            const claimedAt = item.status === 'done' ? null : (prevItem?.claimed_at ?? null);
            upsertItemStmt.run(
              itemId,
              projectId,
              stageId,
              item.title,
              item.kind,
              item.status,
              dueDate,
              effectiveSummary,
              doneWhen,
              outcomesJson,
              dependsJson,
              relatedDocsJson,
              evidenceJson,
              claimedBy,
              claimedAt,
              now,
            );
          }
          setTaskFieldsStmt.run(
            finalAssignee,
            reviewers[0] ?? null,
            reviewers.length > 0 ? JSON.stringify(reviewers) : null,
            reviewers.length > 0 ? (finalReviewPolicy ?? null) : null,
            serializeReviewConfirmations(reviewGate.confirmations, confirmationMeta),
            item.priority ?? prevItem?.priority ?? (prevItem ? null : 'normal'),
            prevItem?.created_by ??
              item.createdBy ??
              (prevItem ? null : (item.claim?.agent ?? null)),
            prevItem?.created_at ?? item.createdAt ?? (prevItem ? null : now),
            item.startedAt ?? prevItem?.started_at ?? (finalStatus === 'in_progress' ? now : null),
            finalStatus === 'done'
              ? (item.doneAt ??
                  (prevItem?.status === 'done' && prevItem.done_at ? prevItem.done_at : now))
              : null,
            itemId,
          );
          // claimed_by_grant_id: the grant of the latest claim (null when claimed without one);
          // kept after release/done so the former worker's grant still cannot approve the work.
          const nextClaimedByGrantId = item.claim
            ? callerGrantId
            : (prevItem?.claimed_by_grant_id ?? null);
          // Review-only calls (see isReviewOnlyCall above) do not count as work on the task.
          const nextLastMutatedByGrantId =
            callerGrantId && !isReviewOnlyCall
              ? callerGrantId
              : (prevItem?.last_mutated_by_grant_id ?? null);
          setGrantFieldsStmt.run(
            nextClaimedByGrantId,
            nextLastMutatedByGrantId,
            nextSpecVersion,
            serializeReviewConfirmations(reviewGate.confirmations, confirmationMeta),
            itemId,
          );
          if (takeoverFrom && item.claim) {
            // Never resolve mentions from actor labels in a system-generated audit note.
            insItemComment.run(
              makeId('cmt'),
              itemId,
              'Pharos',
              null,
              `Explicit claim takeover from "${takeoverFrom}" to "${item.claim.agent}".`,
              0,
              now,
            );
          }
          upsertedItemIds.push(itemId);
        }
      }

      const createdCommentIds: string[] = [];
      const commentWarnings: string[] = [];
      if (input.comments && input.comments.length > 0) {
        const findDoc = this.db.prepare(
          'SELECT id, project_id, comments_json FROM documents WHERE id = ?',
        );
        const updateDocComments = this.db.prepare(
          'UPDATE documents SET comments_json = ? WHERE id = ?',
        );
        const findDecision = this.db.prepare(
          'SELECT id, project_id, comments_json FROM decisions WHERE id = ?',
        );
        const updateDecisionComments = this.db.prepare(
          'UPDATE decisions SET comments_json = ? WHERE id = ?',
        );
        for (const c of input.comments) {
          const commentId = makeId('cmt');
          if (c.itemId) {
            const targetItem = findItem.get(c.itemId) as RawItemRow | undefined;
            if (!targetItem) {
              throw new PharosStoreError(`Item not found: ${c.itemId}`, 404);
            }
            if (targetItem.project_id !== projectId) {
              throw new PharosStoreError(
                `Item "${c.itemId}" does not belong to project "${projectId}"`,
                400,
              );
            }
            const resolvedTo = this.resolveCommentRecipientInTx({
              projectId,
              author: c.author,
              body: c.body,
              explicitTo: c.to,
              itemRow: targetItem,
            });
            insItemComment.run(
              commentId,
              c.itemId,
              c.author,
              resolvedTo ?? null,
              c.body,
              c.requiresAck ? 1 : 0,
              now,
            );
          } else if (c.documentId) {
            const targetDoc = findDoc.get(c.documentId) as
              { id: string; project_id: string; comments_json: string } | undefined;
            if (!targetDoc) {
              throw new PharosStoreError(`Document not found: ${c.documentId}`, 404);
            }
            if (targetDoc.project_id !== projectId) {
              throw new PharosStoreError(
                `Document "${c.documentId}" does not belong to project "${projectId}"`,
                400,
              );
            }
            const resolvedTo = this.resolveCommentRecipientInTx({
              projectId,
              author: c.author,
              body: c.body,
              explicitTo: c.to,
            });
            const existingComments = safeJsonParse<DocumentComment[]>(targetDoc.comments_json, []);
            const nextComment: DocumentComment = {
              id: commentId,
              documentId: c.documentId,
              author: c.author,
              ...(resolvedTo ? { to: resolvedTo } : {}),
              body: c.body,
              ...(c.requiresAck ? { requiresAck: true } : {}),
              createdAt: now,
            };
            existingComments.push(nextComment);
            updateDocComments.run(JSON.stringify(existingComments), c.documentId);
          } else if (c.decisionId) {
            const target = findDecision.get(c.decisionId) as
              { id: string; project_id: string; comments_json: string } | undefined;
            if (!target) {
              throw new PharosStoreError(`Decision not found: ${c.decisionId}`, 404);
            }
            if (target.project_id !== projectId) {
              throw new PharosStoreError(
                `Decision "${c.decisionId}" does not belong to project "${projectId}"`,
                400,
              );
            }
            const resolvedTo = this.resolveCommentRecipientInTx({
              projectId,
              author: c.author,
              body: c.body,
              explicitTo: c.to,
            });
            const existing = safeJsonParse<DecisionComment[]>(target.comments_json, []);
            existing.push({
              id: commentId,
              decisionId: c.decisionId,
              author: c.author,
              ...(resolvedTo ? { to: resolvedTo } : {}),
              body: c.body,
              ...(c.requiresAck ? { requiresAck: true } : {}),
              createdAt: now,
            });
            updateDecisionComments.run(JSON.stringify(existing), c.decisionId);
          }
          createdCommentIds.push(commentId);
          const trimmed = c.body.trim();
          const nonEmptyLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
          if (trimmed.length > 320 || nonEmptyLines > 4) {
            commentWarnings.push(
              `Comment ${commentId} is long (${trimmed.length} chars, ${nonEmptyLines} lines). Comment space is narrow — keep comments short and scannable (1–3 sentences, <= 280 chars), and publish a visual report (publish_document) or file (attach_file) linked with [Report Title](doc_…) or [File Name](file_…) for longer details.`,
            );
          }
          // Warn when bare internal Pharos IDs leak into visible comment text (ignore Markdown link targets and URLs)
          const visibleCommentText = trimmed
            .replace(/\[([^\]\n]{1,120})\]\([^)\s\n]{1,1000}\)/g, '$1')
            .replace(/https?:\/\/[^\s<>]+|\/(?:projects|reports|api)\/[^\s<>]+/gi, ' ');
          const bareIds = [
            ...new Set(
              [
                ...visibleCommentText.matchAll(
                  /\b(?:prj|stg|itm|doc|file|dec|req|cmt)_[A-Za-z0-9_-]{2,}\b(?!\.[A-Za-z0-9]{2,5}\b)/g,
                ),
              ].map((m) => m[0]!),
            ),
          ];
          if (bareIds.length > 0) {
            commentWarnings.push(
              `Comment ${commentId} uses raw Pharos ID(s) (${bareIds.slice(0, 3).join(', ')}) in visible text. Speak in human-readable titles instead — link entities as [Human Title](id) or [Human Title](url) so the owner reads natural titles.`,
            );
          }
        }
      }

      const resolvedCommentIds: string[] = [];
      if (input.resolveComments && input.resolveComments.length > 0) {
        for (const r of input.resolveComments) {
          const resolved = this.resolveCommentInTx(r.commentId, r.resolvedBy, now, projectId);
          resolvedCommentIds.push(resolved.commentId);
        }
      }

      const tidySuggestionIds: string[] = [];
      const withdrawnTidySuggestionIds: string[] = [];
      for (const s of input.suggestTidy ?? []) {
        if (s.withdraw) withdrawnTidySuggestionIds.push(this.withdrawTidySuggestionInTx(projectId, s));
        else tidySuggestionIds.push(this.suggestTidyInTx(projectId, s, now));
      }

      return {
        project: this.resolveProject(projectId),
        stageIds: upsertedStageIds,
        itemIds: upsertedItemIds,
        commentIds: createdCommentIds,
        ...(resolvedCommentIds.length > 0 ? { resolvedCommentIds } : {}),
        ...(commentWarnings.length > 0 ? { commentWarnings } : {}),
        ...(tidySuggestionIds.length > 0 ? { tidySuggestionIds } : {}),
        ...(withdrawnTidySuggestionIds.length > 0 ? { withdrawnTidySuggestionIds } : {}),
      };
    });
  }

  // ── Tidy suggestions: agents suggest, only the owner archives or dismisses ──

  /**
   * The thing a suggestion is about, or undefined once it is deleted. Its version covers all the
   * owner reads on it, so a rename or a new link voids a suggestion just like new content does.
   */
  private tidyTarget(kind: 'report' | 'decision', id: string): TidyTarget | undefined {
    const versionOf = (parts: unknown[]) =>
      createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
    if (kind === 'report') {
      const row = this.db
        .prepare(
          `SELECT project_id, title, summary, takeaway, archived_at, revision_number, superseded_by, sources_json, certainty, pinned, parent_document_id
           FROM documents WHERE id = ?`,
        )
        .get(id) as unknown as
        | Pick<
            RawDocumentRow,
            'project_id' | 'title' | 'summary' | 'takeaway' | 'archived_at' | 'revision_number' | 'superseded_by' | 'sources_json' | 'certainty' | 'pinned' | 'parent_document_id'
          >
        | undefined;
      return (
        row && {
          projectId: row.project_id,
          title: row.title,
          active: !row.archived_at,
          version: versionOf([
            ...[row.revision_number ?? 1, row.title, row.summary, row.takeaway],
            ...[row.superseded_by, row.sources_json, row.certainty],
            ...[row.pinned, row.parent_document_id],
            this.db
              .prepare(
                'SELECT key, value_json FROM document_field_values WHERE document_id = ? ORDER BY key',
              )
              .all(id),
          ]),
        }
      );
    }
    const row = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id) as unknown as
      RawDecisionRow | undefined;
    return (
      row && {
        projectId: row.project_id,
        title: row.title,
        active: row.status === 'open',
        version: versionOf([
          ...[row.title, row.context, row.options_json, row.due_date],
          ...[row.document_id, row.stage_id, row.sources_json],
        ]),
      }
    );
  }

  /**
   * What a suggestion may still act on: there, waiting, unedited since, and without a newer note
   * to the owner that archiving would take out of the Inbox. Undefined means it is void.
   */
  private currentTidyTarget(row: RawTidySuggestionRow): TidyTarget | undefined {
    const target = row.document_id
      ? this.tidyTarget('report', row.document_id)
      : this.tidyTarget('decision', row.decision_id!);
    if (!target?.active || target.version !== row.target_version) return undefined;
    if (!row.document_id) return target;
    const doc = this.db
      .prepare('SELECT comments_json FROM documents WHERE id = ?')
      .get(row.document_id) as { comments_json: string };
    const newNote = safeJsonParse<DocumentComment[]>(doc.comments_json, []).some(
      (c) =>
        !c.resolvedAt && c.createdAt > row.created_at && isRecipientForOwner(c.to, c.author),
    );
    return newNote ? undefined : target;
  }

  /** Open suggestions whose report or card is still there, still waiting, and not edited since. */
  private openTidySuggestions(): TidySuggestion[] {
    const rows = this.db
      .prepare("SELECT * FROM tidy_suggestions WHERE status = 'open' ORDER BY created_at DESC, rowid DESC")
      .all() as unknown as RawTidySuggestionRow[];
    return rows.flatMap((row) => {
      const target = this.currentTidyTarget(row);
      if (!target) return [];
      return {
        id: row.id,
        projectId: row.project_id,
        kind: row.document_id ? ('report' as const) : ('decision' as const),
        targetId: (row.document_id ?? row.decision_id)!,
        targetTitle: target.title,
        reason: row.reason,
        suggestedBy: row.suggested_by,
        createdAt: row.created_at,
      };
    });
  }

  private suggestTidyInTx(projectId: string, input: TidySuggestionInput, now: string): string {
    const isReport = Boolean(input.documentId);
    const targetId = (input.documentId ?? input.decisionId)!;
    const target = this.tidyTarget(isReport ? 'report' : 'decision', targetId);
    const noun = isReport ? 'Report' : 'Decision';
    if (!target) throw new PharosStoreError(`${noun} not found: ${targetId}`, 404);
    if (target.projectId !== projectId) {
      throw new PharosStoreError(`${noun} "${targetId}" belongs to a different project`, 409);
    }
    if (!target.active) {
      throw new PharosStoreError(
        `"${target.title}" is already ${isReport ? 'archived' : 'answered'}; nothing to suggest.`,
        409,
      );
    }
    const column = isReport ? 'document_id' : 'decision_id';
    const existing = this.db
      .prepare(`SELECT * FROM tidy_suggestions WHERE ${column} = ?`)
      .get(targetId) as unknown as RawTidySuggestionRow | undefined;
    if (existing?.status === 'kept' && existing.target_version === target.version) {
      throw new PharosStoreError(
        `The owner chose to keep "${target.title}". Do not suggest it again unless it changes.`,
        409,
      );
    }
    if (
      existing?.status === 'open' &&
      this.currentTidyTarget(existing) &&
      existing.reason === input.reason &&
      existing.suggested_by === input.suggestedBy
    ) {
      return existing.id;
    }
    // Any other row is replaced, so a page that still shows it cannot approve what it never showed.
    if (existing) this.db.prepare('DELETE FROM tidy_suggestions WHERE id = ?').run(existing.id);
    const id = makeId('tdy');
    this.db
      .prepare(
        `INSERT INTO tidy_suggestions (id, project_id, ${column}, reason, suggested_by, target_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, projectId, targetId, input.reason!, input.suggestedBy, target.version, now);
    return id;
  }

  private withdrawTidySuggestionInTx(projectId: string, input: TidySuggestionInput): string {
    const column = input.documentId ? 'document_id' : 'decision_id';
    const targetId = (input.documentId ?? input.decisionId)!;
    const row = this.db
      .prepare(
        `SELECT id FROM tidy_suggestions WHERE ${column} = ? AND project_id = ? AND status = 'open'`,
      )
      .get(targetId, projectId) as { id: string } | undefined;
    if (!row) throw new PharosStoreError(`No open suggestion for ${targetId}`, 404);
    this.db.prepare('DELETE FROM tidy_suggestions WHERE id = ?').run(row.id);
    return row.id;
  }

  /** The owner acted on the thing itself, so an open suggestion about it is settled. */
  private clearOpenTidySuggestionInTx(column: 'document_id' | 'decision_id', targetId: string): void {
    this.db
      .prepare(`DELETE FROM tidy_suggestions WHERE ${column} = ? AND status = 'open'`)
      .run(targetId);
  }

  /**
   * Owner only. Approve archives the reports and dismisses the cards together; keep closes the
   * suggestion and changes nothing else; undo takes either answer back. A report or card that
   * changed in the meantime is skipped, never overwritten.
   */
  resolveTidySuggestions(rawInput: ResolveTidySuggestionsInput): ResolveTidySuggestionsResult {
    const input = ResolveTidySuggestionsInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const now = nowIso();
      const resolutionId = input.action === 'undo' ? null : makeId('tres');
      const ids: string[] = [];
      const skippedIds: string[] = [];
      const projectIds = new Set<string>();
      const save = this.db.prepare(
        `UPDATE tidy_suggestions SET status = ?, resolved_at = ?, resolution_id = ?, undo_json = ?
         WHERE id = ?`,
      );
      const note = (id: string, row: RawTidySuggestionRow | undefined, ok: boolean) => {
        (ok ? ids : skippedIds).push(id);
        if (ok) projectIds.add(row!.project_id);
      };

      if (input.action === 'undo') {
        const rows = this.db
          .prepare('SELECT * FROM tidy_suggestions WHERE resolution_id = ?')
          .all(input.resolutionId) as unknown as RawTidySuggestionRow[];
        for (const row of rows) {
          const ok = row.status === 'kept' || this.undoTidyInTx(row);
          if (ok) save.run('open', null, null, null, row.id);
          note(row.id, row, ok);
        }
      } else {
        const find = this.db.prepare("SELECT * FROM tidy_suggestions WHERE id = ? AND status = 'open'");
        for (const id of new Set(input.ids)) {
          const row = find.get(id) as unknown as RawTidySuggestionRow | undefined;
          // The owner approved what they saw listed: anything edited since stays where it is.
          if (!row || !this.currentTidyTarget(row)) {
            note(id, row, false);
          } else if (input.action === 'keep') {
            save.run('kept', now, resolutionId, null, id);
            note(id, row, true);
          } else {
            const undo = this.applyTidyInTx(row, now);
            if (undo) save.run('approved', now, resolutionId, JSON.stringify(undo), id);
            note(id, row, Boolean(undo));
          }
        }
      }
      return {
        action: input.action,
        resolutionId: ids.length > 0 ? resolutionId : null,
        ids,
        skippedIds,
        projectIds: [...projectIds],
      };
    });
  }

  private applyTidyInTx(row: RawTidySuggestionRow, now: string): TidyUndo | null {
    if (row.document_id) {
      const res = this.db
        .prepare('UPDATE documents SET archived_at = ? WHERE id = ? AND archived_at IS NULL')
        .run(now, row.document_id);
      return Number(res.changes) === 1 ? {} : null;
    }
    const decision = this.db
      .prepare("SELECT * FROM decisions WHERE id = ? AND status = 'open'")
      .get(row.decision_id) as unknown as RawDecisionRow | undefined;
    if (!decision) return null;
    this.db
      .prepare(
        `UPDATE decisions
         SET status = 'declined', chosen_option = NULL, decided_by = 'owner', updated_at = ?
         WHERE id = ?`,
      )
      .run(now, decision.id);
    return {
      updatedAt: decision.updated_at,
      resolvedCommentIds: this.resolveOwnerNotesForDecisionInTx(decision, now, row.created_at),
    };
  }

  private undoTidyInTx(row: RawTidySuggestionRow): boolean {
    const at = row.resolved_at!;
    if (row.document_id) {
      const res = this.db
        .prepare('UPDATE documents SET archived_at = NULL WHERE id = ? AND archived_at = ?')
        .run(row.document_id, at);
      return Number(res.changes) === 1;
    }
    const undo = safeJsonParse<TidyUndo>(row.undo_json ?? '{}', {});
    const res = this.db
      .prepare(
        `UPDATE decisions SET status = 'open', decided_by = NULL, updated_at = ?
         WHERE id = ? AND status = 'declined' AND updated_at = ?`,
      )
      .run(undo.updatedAt ?? nowIso(), row.decision_id, at);
    if (Number(res.changes) !== 1) return false;
    this.unresolveNotesInTx(new Set(undo.resolvedCommentIds ?? []), at);
    return true;
  }

  /** Reopens only the notes one dismissal closed: same ids, same time, closed by Pharos. */
  private unresolveNotesInTx(ids: Set<string>, at: string): void {
    if (ids.size === 0) return;
    const reopenItem = this.db.prepare(
      `UPDATE item_comments SET resolved_at = NULL, resolved_by = NULL
       WHERE id = ? AND resolved_at = ? AND resolved_by = 'pharos'`,
    );
    for (const id of ids) reopenItem.run(id, at);
    for (const table of ['documents', 'decisions'] as const) {
      const rows = this.db
        .prepare(`SELECT id, comments_json FROM ${table} WHERE instr(comments_json, ?) > 0`)
        .all(at) as Array<{ id: string; comments_json: string }>;
      for (const r of rows) {
        const comments = safeJsonParse<Array<DocumentComment | DecisionComment>>(r.comments_json, []);
        const next = comments.map((c) => {
          if (!ids.has(c.id) || c.resolvedAt !== at || c.resolvedBy !== 'pharos') return c;
          const { resolvedAt: _at, resolvedBy: _by, ...open } = c;
          return open;
        });
        this.db
          .prepare(`UPDATE ${table} SET comments_json = ? WHERE id = ?`)
          .run(JSON.stringify(next), r.id);
      }
    }
  }

  private validateDocumentLinksInTx(
    projectId: string,
    docId: string,
    { parentDocumentId, supersededBy }: Pick<PharosDocument, 'parentDocumentId' | 'supersededBy'>,
    options?: { restoring?: boolean; existingParentDocumentId?: string | null },
  ): void {
    if (!parentDocumentId && !supersededBy) return;
    const lookup = this.db.prepare(
      'SELECT project_id, parent_document_id, superseded_by, archived_at FROM documents WHERE id = ?',
    );
    const target = (id: string, label: string) => {
      const row = lookup.get(id) as
        | Pick<RawDocumentRow, 'project_id' | 'parent_document_id' | 'superseded_by' | 'archived_at'>
        | undefined;
      if (!row) throw new PharosStoreError(`${label} document not found: ${id}`, 404);
      if (row.project_id !== projectId) {
        throw new PharosStoreError(`${label} document "${id}" belongs to a different project`, 409);
      }
      return row;
    };

    if (parentDocumentId) {
      if (parentDocumentId === docId) {
        throw new PharosStoreError('A document cannot be its own parent', 400);
      }
      const parent = target(parentDocumentId, 'Parent');
      // A backup or an unchanged re-save may repeat a parent that was archived after linking.
      const unchangedParent = parentDocumentId === options?.existingParentDocumentId;
      if (parent.archived_at && !options?.restoring && !unchangedParent) {
        throw new PharosStoreError('An archived document cannot be a new parent', 400);
      }
      if (parent.parent_document_id) {
        throw new PharosStoreError('A parent must be a root document (max depth is 1)', 400);
      }
      const child = this.db
        .prepare('SELECT 1 FROM documents WHERE project_id = ? AND parent_document_id = ? LIMIT 1')
        .get(projectId, docId);
      if (child) {
        throw new PharosStoreError('A document with children must remain a root (max depth is 1)', 400);
      }
    }

    if (supersededBy) {
      if (supersededBy === docId) {
        throw new PharosStoreError('A document cannot supersede itself', 400);
      }
      const visited = new Set([docId]);
      let next: string | null = supersededBy;
      while (next) {
        if (visited.has(next)) {
          throw new PharosStoreError('The supersededBy link would create a cycle', 400);
        }
        visited.add(next);
        next = target(next, 'Superseding').superseded_by;
      }
    }
  }

  private similarTopicInTx(projectId: string, docId: string, topic: string): string | undefined {
    // Match the active library shown by project_snapshot, including file-only topics.
    const topics = this.db
      .prepare(
        `SELECT folder FROM documents WHERE project_id = ? AND archived_at IS NULL AND id <> ?
         UNION SELECT folder FROM files WHERE project_id = ?`,
      )
      .all(projectId, docId, projectId) as { folder: string }[];
    if (topics.some(({ folder }) => folder === topic)) return;
    const name = normalizedTopic(topic);
    const plural = pluralTopic(name);
    return topics.find(({ folder }) => {
      const other = normalizedTopic(folder);
      return name === other || plural === other || name === pluralTopic(other);
    })?.folder;
  }

  private getPublishTargetRow(documentId: string): PublishTargetRow | undefined {
    return this.db
      .prepare(
        `SELECT id, project_id, folder, parent_document_id, sort_order, superseded_by,
                pinned, kind, certainty, sources_json, title, summary, takeaway, html,
                archived_at, updated_at, revision_number, last_viewed_revision, last_content_updated_at
         FROM documents WHERE id = ?`,
      )
      .get(documentId) as PublishTargetRow | undefined;
  }

  inspectPublishTarget(projectIdOrSlug: string, documentId?: string): PublishTargetInspection {
    const project = this.resolveProject(projectIdOrSlug);
    if (!documentId) {
      return { projectId: project.id, exists: false, fingerprint: null };
    }
    const row = this.getPublishTargetRow(documentId);
    if (!row) {
      return { projectId: project.id, exists: false, fingerprint: null };
    }
    if (row.project_id !== project.id) {
      throw new PharosStoreError(`Document "${documentId}" belongs to a different project`, 409);
    }
    return {
      projectId: project.id,
      exists: true,
      fingerprint: computeDocumentStateFingerprint(row),
    };
  }

  /** Moves a report without its HTML. The date and revision stay, as for an owner edit. */
  updateDocumentPlacement(rawInput: UpdateDocumentPlacementInput): UpdateDocumentPlacementResult {
    const input = UpdateDocumentPlacementInputSchema.parse(rawInput);
    const project = this.resolveProject(input.projectId);
    return this.withTransaction(() => {
      const row = this.getPublishTargetRow(input.id);
      if (!row) throw new PharosStoreError(`Document not found: ${input.id}`, 404);
      if (row.project_id !== project.id) {
        throw new PharosStoreError(`Document "${input.id}" belongs to a different project`, 409);
      }
      this.validateDocumentLinksInTx(project.id, row.id, input, {
        existingParentDocumentId: row.parent_document_id,
      });
      const wiki = mergeDocumentWikiFields(input, row);
      const topic = input.topic ?? input.folder ?? row.folder;
      const similar =
        topic === row.folder ? undefined : this.similarTopicInTx(project.id, row.id, topic);
      this.db
        .prepare(
          `UPDATE documents SET folder = ?, parent_document_id = ?, sort_order = ?, superseded_by = ?
           WHERE id = ?`,
        )
        .run(topic, wiki.parentDocumentId, wiki.sortOrder, wiki.supersededBy, row.id);
      return {
        id: row.id,
        projectId: project.id,
        title: row.title,
        topic,
        ...wiki,
        ...(similar
          ? {
              topicWarning: `Near-duplicate topic "${topic}". Reuse "${similar}" if you meant the existing topic.`,
            }
          : {}),
      };
    });
  }

  publishDocument(rawInput: PublishDocumentInput): {
    document: PharosDocument;
    qualityWarnings: string[];
    fulfilledRequestId?: string;
    linkedItemIds: string[];
    autoLinkedItemIds?: string[];
    autoLinkedFileIds?: string[];
    suggestedItems?: Array<{ id: string; title: string; status: Item['status'] }>;
  } {
    return this.publishDocumentInternal(rawInput);
  }

  publishDocumentWithPrecondition(
    rawInput: PublishDocumentInput,
    precondition: DocumentTargetPrecondition,
  ): {
    document: PharosDocument;
    qualityWarnings: string[];
    fulfilledRequestId?: string;
    linkedItemIds: string[];
    autoLinkedItemIds?: string[];
    autoLinkedFileIds?: string[];
    suggestedItems?: Array<{ id: string; title: string; status: Item['status'] }>;
  } {
    if (
      precondition.mode === 'update' &&
      (!precondition.expectedFingerprint || !precondition.expectedFingerprint.trim())
    ) {
      throw new PharosStoreError(
        'Update precondition requires a non-empty expectedFingerprint.',
        400,
      );
    }
    return this.publishDocumentInternal(rawInput, precondition);
  }

  private publishDocumentInternal(
    rawInput: PublishDocumentInput,
    precondition?: DocumentTargetPrecondition,
  ): {
    document: PharosDocument;
    qualityWarnings: string[];
    fulfilledRequestId?: string;
    linkedItemIds: string[];
    autoLinkedItemIds?: string[];
    autoLinkedFileIds?: string[];
    suggestedItems?: Array<{ id: string; title: string; status: Item['status'] }>;
  } {
    const input = PublishDocumentInputSchema.parse(rawInput);
    const project = this.resolveProject(input.projectId);

    const validation = validateAndLintReport(input.html);
    if (!validation.ok) {
      throw new PharosStoreError(formatReportValidationError(validation), 400);
    }

    const storedHtml = prepareStoredReportHtml(input.html, input.title);
    const htmlRefs = validation.references;
    const now = nowIso();

    const published = this.withTransaction(() => {
      const existing = input.id ? this.getPublishTargetRow(input.id) : undefined;
      if (existing && existing.project_id !== project.id) {
        throw new PharosStoreError(`Document "${input.id}" belongs to a different project`, 409);
      }
      if (precondition) {
        if (precondition.mode === 'create' && existing) {
          throw new PharosStoreError(
            `Document "${existing.id}" was already created before this staged HTML upload was finalized.`,
            409,
          );
        }
        if (precondition.mode === 'update') {
          if (!existing) {
            throw new PharosStoreError(
              `Document "${input.id ?? ''}" was deleted before this staged HTML upload was finalized.`,
              409,
            );
          }
          if (computeDocumentStateFingerprint(existing) !== precondition.expectedFingerprint) {
            throw new PharosStoreError(
              `Document "${existing.id}" was modified while the staged HTML upload was in progress; re-prepare and publish against the latest version.`,
              409,
            );
          }
        }
      }

      let reqRow:
        | { id: string; document_id: string | null; reference_files_json: string }
        | undefined;
      if (input.requestId) {
        reqRow = this.db
          .prepare(
            'SELECT id, document_id, reference_files_json FROM requests WHERE id = ? AND project_id = ?',
          )
          .get(input.requestId, project.id) as
          | { id: string; document_id: string | null; reference_files_json: string }
          | undefined;
        if (!reqRow) {
          throw new PharosStoreError(`Request not found in project: ${input.requestId}`, 404);
        }
      }

      const projectFileIds = new Set(
        (
          this.db
            .prepare('SELECT id FROM files WHERE project_id = ?')
            .all(project.id) as Array<{ id: string }>
        ).map((r) => r.id),
      );

      const docId = existing?.id ?? input.id ?? makeId('doc');
      this.validateDocumentLinksInTx(project.id, docId, input, {
        existingParentDocumentId: existing?.parent_document_id ?? null,
      });
      const { parentDocumentId, sortOrder, supersededBy } = mergeDocumentWikiFields(input, existing);
      const topic = input.topic ?? input.folder!;
      const kind = input.kind ?? (existing?.kind as PharosDocument['kind'] | undefined) ?? 'report';
      const certainty =
        input.certainty ??
        (existing?.certainty as PharosDocument['certainty'] | undefined) ??
        'sourced';

      // Build sourceFileIds: explicit (or existing) + auto-extracted HTML data-file-id + owner request reference files
      const baseFiles =
        input.sourceFileIds ?? (existing ? safeJsonParse<string[]>(existing.sources_json, []) : []);
      const sourceFileIds: string[] = [];
      const seenFiles = new Set<string>();
      for (const fid of baseFiles) {
        if (!fid || seenFiles.has(fid)) continue;
        seenFiles.add(fid);
        sourceFileIds.push(fid);
      }
      const autoLinkedFileIds: string[] = [];
      const addAutoFile = (fid: string) => {
        if (!projectFileIds.has(fid) || seenFiles.has(fid)) return;
        seenFiles.add(fid);
        sourceFileIds.push(fid);
        autoLinkedFileIds.push(fid);
      };
      for (const fid of htmlRefs.fileIds) addAutoFile(fid);
      if (input.sourceFileIds === undefined && reqRow) {
        for (const fid of safeJsonParse<string[]>(reqRow.reference_files_json, [])) {
          addAutoFile(fid);
        }
      }

      const pinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : (existing?.pinned ?? 0);
      const lint = lintVisualReportHtml(storedHtml, {
        takeaway: input.takeaway,
        sourceFileIds,
      });
      if (topic !== existing?.folder) {
        const similar = this.similarTopicInTx(project.id, docId, topic);
        if (similar) {
          lint.warnings.push(
            `Near-duplicate topic "${topic}". Reuse "${similar}" if you meant the existing topic.`,
          );
        }
      }

      const nextHtmlHash = hashReportHtml(storedHtml);
      let nextRevisionNumber = 1;
      let nextContentUpdatedAt = now;
      let shouldRecordRevision = true;

      if (existing) {
        const prevRevNum = Math.max(1, Number(existing.revision_number ?? 1));
        const prevContentUpdatedAt = existing.last_content_updated_at ?? existing.updated_at;
        // Backfill the prior revision snapshot if missing (e.g. first update of a pre-upgrade report)
        this.db
          .prepare(
            `INSERT OR IGNORE INTO document_revisions
               (document_id, revision_number, title, summary, takeaway, html, html_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            docId,
            prevRevNum,
            existing.title,
            existing.summary,
            existing.takeaway,
            existing.html,
            hashReportHtml(existing.html),
            prevContentUpdatedAt,
          );

        const sameTitle = existing.title.trim() === input.title.trim();
        const sameTakeaway = existing.takeaway.trim() === input.takeaway.trim();
        const sameHtml =
          existing.html === storedHtml ||
          canonicalizeReportHtmlForCompare(existing.html) ===
            canonicalizeReportHtmlForCompare(storedHtml);
        const contentChanged = !(sameTitle && sameTakeaway && sameHtml);

        if (contentChanged) {
          nextRevisionNumber = prevRevNum + 1;
          nextContentUpdatedAt = now;
          shouldRecordRevision = true;
        } else {
          nextRevisionNumber = prevRevNum;
          nextContentUpdatedAt = prevContentUpdatedAt;
          shouldRecordRevision = false;
        }
      }

      this.db
        .prepare(
          `INSERT INTO documents (id, project_id, folder, parent_document_id, sort_order, superseded_by,
              title, kind, summary, takeaway, certainty, html, sources_json, warnings_json, pinned,
              revision_number, last_content_updated_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             folder = excluded.folder,
             parent_document_id = excluded.parent_document_id,
             sort_order = excluded.sort_order,
             superseded_by = excluded.superseded_by,
             title = excluded.title,
             kind = excluded.kind,
             summary = excluded.summary,
             takeaway = excluded.takeaway,
             certainty = excluded.certainty,
             html = excluded.html,
             sources_json = excluded.sources_json,
             warnings_json = excluded.warnings_json,
             pinned = excluded.pinned,
             revision_number = excluded.revision_number,
             last_content_updated_at = excluded.last_content_updated_at,
             updated_at = excluded.updated_at`,
        )
        .run(
          docId,
          project.id,
          topic,
          parentDocumentId,
          sortOrder,
          supersededBy,
          input.title,
          kind,
          input.summary,
          input.takeaway,
          certainty,
          storedHtml,
          JSON.stringify(sourceFileIds),
          JSON.stringify(lint.warnings),
          pinned,
          nextRevisionNumber,
          nextContentUpdatedAt,
          now,
        );

      if (shouldRecordRevision) {
        this.db
          .prepare(
            `INSERT INTO document_revisions
               (document_id, revision_number, title, summary, takeaway, html, html_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(document_id, revision_number) DO UPDATE SET
               title = excluded.title,
               summary = excluded.summary,
               takeaway = excluded.takeaway,
               html = excluded.html,
               html_hash = excluded.html_hash,
               created_at = excluded.created_at`,
          )
          .run(
            docId,
            nextRevisionNumber,
            input.title,
            input.summary,
            input.takeaway,
            storedHtml,
            nextHtmlHash,
            nextContentUpdatedAt,
          );
        this.pruneDocumentRevisionsTx(
          docId,
          existing?.last_viewed_revision != null ? Number(existing.last_viewed_revision) : null,
        );
      }

      if (input.fieldValues && Object.keys(input.fieldValues).length > 0) {
        const updatedBy = input.agent ?? 'agent';
        this.upsertFieldValuesTx(docId, input.fieldValues, updatedBy, now);
      }

      let fulfilledRequestId: string | undefined;
      if (reqRow) {
        this.db
          .prepare(
            `UPDATE requests
             SET status = 'fulfilled', result_document_id = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(docId, now, reqRow.id);
        fulfilledRequestId = reqRow.id;
      }

      // Wire task links atomically: explicit relatedItemIds, HTML data-item-id, requestId source tasks, or single active claimed task
      const projectItemRows = this.db
        .prepare(
          `SELECT id, title, status, related_docs_json, claimed_by, archived_at, updated_at
           FROM items
           WHERE project_id = ?`,
        )
        .all(project.id) as Array<{
        id: string;
        title: string;
        status: Item['status'];
        related_docs_json: string;
        claimed_by: string | null;
        archived_at: string | null;
        updated_at: string;
      }>;
      const itemRowById = new Map(projectItemRows.map((row) => [row.id, row]));

      const itemsToLink = new Set<string>();
      const autoLinkedItemIds: string[] = [];

      if (input.relatedItemIds) {
        for (const itemId of input.relatedItemIds) {
          if (!itemRowById.has(itemId)) {
            throw new PharosStoreError(`Item not found in project: ${itemId}`, 404);
          }
          itemsToLink.add(itemId);
        }
      }

      const addAutoItem = (itemId: string) => {
        const row = itemRowById.get(itemId);
        if (!row || row.archived_at || itemsToLink.has(itemId)) return;
        itemsToLink.add(itemId);
        const existingDocs = safeJsonParse<string[]>(row.related_docs_json, []);
        if (!existingDocs.includes(docId)) {
          autoLinkedItemIds.push(itemId);
        }
      };

      // Always honor explicit inline data-item-id citations inside the published HTML
      for (const itemId of htmlRefs.itemIds) addAutoItem(itemId);

      // Inherit tasks linked to a request's source document when caller omitted explicit relatedItemIds
      if (input.relatedItemIds === undefined && reqRow?.document_id) {
        for (const row of projectItemRows) {
          if (row.archived_at) continue;
          const docs = safeJsonParse<string[]>(row.related_docs_json, []);
          if (docs.includes(reqRow.document_id)) {
            addAutoItem(row.id);
          }
        }
      }

      const alreadyLinkedToDoc = projectItemRows.some(
        (row) =>
          !row.archived_at && safeJsonParse<string[]>(row.related_docs_json, []).includes(docId),
      );

      // Single active claimed task auto-link when caller omitted relatedItemIds and nothing else linked yet
      if (
        input.relatedItemIds === undefined &&
        itemsToLink.size === 0 &&
        !alreadyLinkedToDoc &&
        input.agent?.trim()
      ) {
        const normalizedAgent = input.agent.trim().toLowerCase();
        const claimedActive = projectItemRows.filter(
          (row) =>
            !row.archived_at &&
            row.status !== 'done' &&
            row.claimed_by?.trim().toLowerCase() === normalizedAgent,
        );
        if (claimedActive.length === 1) {
          addAutoItem(claimedActive[0]!.id);
        }
      }

      if (itemsToLink.size > 0) {
        const updateItemDocs = this.db.prepare(
          'UPDATE items SET related_docs_json = ?, updated_at = ? WHERE id = ?',
        );
        for (const itemId of itemsToLink) {
          const row = itemRowById.get(itemId)!;
          const docs = safeJsonParse<string[]>(row.related_docs_json, []);
          if (!docs.includes(docId)) {
            const nextDocs = [...docs, docId];
            row.related_docs_json = JSON.stringify(nextDocs);
            updateItemDocs.run(row.related_docs_json, now, itemId);
          }
        }
      }

      const linkedItemIds = projectItemRows
        .filter(
          (row) =>
            !row.archived_at && safeJsonParse<string[]>(row.related_docs_json, []).includes(docId),
        )
        .map((row) => row.id);

      let suggestedItems: Array<{ id: string; title: string; status: Item['status'] }> | undefined;
      if (linkedItemIds.length === 0) {
        const statusRank: Record<Item['status'], number> = {
          in_progress: 0,
          blocked: 1,
          open: 2,
          done: 3,
        };
        const candidates = projectItemRows
          .filter((row) => !row.archived_at && row.status !== 'done')
          .sort((a, b) => {
            const diff = statusRank[a.status] - statusRank[b.status];
            if (diff !== 0) return diff;
            return b.updated_at.localeCompare(a.updated_at);
          })
          .slice(0, 3)
          .map((row) => ({ id: row.id, title: row.title, status: row.status }));
        if (candidates.length > 0) {
          suggestedItems = candidates;
        }
      }

      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id);

      const saved = this.db
        .prepare('SELECT * FROM documents WHERE id = ?')
        .get(docId) as unknown as RawDocumentRow;
      return {
        document: this.mapDocument(saved, this.getDocumentFieldValuesMap(docId)),
        qualityWarnings: lint.warnings,
        ...(fulfilledRequestId ? { fulfilledRequestId } : {}),
        linkedItemIds,
        ...(autoLinkedItemIds.length > 0 ? { autoLinkedItemIds } : {}),
        ...(autoLinkedFileIds.length > 0 ? { autoLinkedFileIds } : {}),
        ...(suggestedItems ? { suggestedItems } : {}),
      };
    });
    this.documentTextCache.delete(published.document.id);
    this.documentMetaCache.delete(published.document.id);
    return published;
  }

  attachFile(rawInput: AttachFileInput, opts?: AttachFileOptions): AttachedFile {
    const input = AttachFileInputSchema.parse(rawInput);
    const project = this.resolveProject(input.projectId);
    const fileId = input.id ?? makeId('file');
    const safeName = sanitizeSegment(input.name, 'attachment');
    const fileType = inferFileType(input.name, input.fileType);
    // Preserve sanitized declared MIME in SQLite so delivery policy can still detect active
    // types (e.g. text/html on an extensionless file) even while serving downgrades Content-Type.
    const mimeType = sanitizeExplicitMimeType(input.mimeType) ?? inferMimeType(input.name);
    const now = nowIso();

    const willWriteBytes = Boolean(
      input.sourcePath || input.contentBase64 !== undefined || input.contentText !== undefined,
    );

    if (input.sourcePath && opts?.allowSourcePath === false) {
      throw new PharosStoreError(
        'Server-local sourcePath imports are disabled over HTTP/MCP network transports by default. Upload bytes with contentText, contentBase64, or PUT /api/files/:id/content (or configure PHAROS_IMPORT_ROOTS on the server), or register a metadata-only pointer via location and locationType.',
        400,
      );
    }

    // Pre-validate ownership and location before writing any file bytes to disk so rejected calls never overwrite stored proof copies
    const preExisting = input.id
      ? (this.db
          .prepare('SELECT project_id, storage_key, location_type, location FROM files WHERE id = ?')
          .get(input.id) as
          | {
              project_id: string;
              storage_key: string | null;
              location_type: string | null;
              location: string | null;
            }
          | undefined)
      : undefined;
    if (preExisting && preExisting.project_id !== project.id) {
      throw new PharosStoreError(`File "${input.id}" belongs to a different project`, 409);
    }
    const preHasBytes = Boolean(willWriteBytes || preExisting?.storage_key);
    const inputLocation = input.location !== undefined ? input.location.trim() || null : undefined;
    const preLocation =
      inputLocation !== undefined ? inputLocation : preExisting?.location?.trim() || null;
    const preLocationType: FileLocationType | null =
      input.locationType !== undefined
        ? input.locationType
        : inputLocation !== undefined
          ? inferFileLocationType(inputLocation, preHasBytes)
          : ((preExisting?.location_type as FileLocationType | null) ??
            (preHasBytes ? 'attached' : null));
    if (preLocationType || preLocation) {
      const preLocCheck = validateFileLocation(preLocationType ?? undefined, preLocation);
      if (!preLocCheck.ok) {
        throw new PharosStoreError(preLocCheck.error, 400);
      }
    }

    let storageKey: string | null = null;
    let sizeBytes: number | null = null;
    let sizeLabel = input.sizeLabel ?? '—';

    if (willWriteBytes) {
      storageKey = join(
        sanitizeSegment(project.id, 'project'),
        `${sanitizeSegment(fileId)}-${safeName}`,
      );

      if (input.sourcePath) {
        const effectiveImportRoots =
          opts?.importRoots !== undefined
            ? opts.importRoots
            : parseImportRoots(process.env['PHAROS_IMPORT_ROOTS']);

        let canonicalSourcePath: string;
        if (effectiveImportRoots.length > 0) {
          const checked = resolveSafeImportSourcePath(input.sourcePath, effectiveImportRoots);
          if (!checked.ok) {
            throw new PharosStoreError(
              checked.message,
              checked.code === 'not_found' ? 404 : checked.code === 'outside_roots' ? 403 : 400,
            );
          }
          canonicalSourcePath = checked.canonicalPath;
        } else {
          if (!existsSync(input.sourcePath)) {
            throw new PharosStoreError(
              `Source file not found on the Pharos server host: ${input.sourcePath}. If Pharos is running on a remote host or container, pass contentBase64 or contentText to upload a stored copy instead of sourcePath, or register a Source Map pointer using location and locationType.`,
              404,
            );
          }
          canonicalSourcePath = realpathSync(input.sourcePath);
        }

        const effectiveSourceMax =
          opts?.maxBytes !== undefined
            ? Math.min(MAX_STREAM_UPLOAD_BYTES, opts.maxBytes)
            : MAX_STREAM_UPLOAD_BYTES;
        sizeBytes = copyFileSafelyToStorage(
          this.paths.filesDir,
          storageKey,
          canonicalSourcePath,
          input.sourcePath,
          effectiveSourceMax,
        );
        sizeLabel = formatBytes(sizeBytes);
      } else if (input.contentBase64 !== undefined) {
        const effectiveInlineMax =
          opts?.maxBytes !== undefined
            ? Math.min(MAX_ATTACH_FILE_BYTES, opts.maxBytes)
            : MAX_ATTACH_FILE_BYTES;
        const buf = Buffer.from(input.contentBase64, 'base64');
        if (buf.byteLength > effectiveInlineMax) {
          throw new PharosStoreError(`File exceeds ${formatBytes(effectiveInlineMax)} limit`, 413);
        }
        writeBufferAtomicallyToStorage(this.paths.filesDir, storageKey, buf);
        sizeBytes = buf.byteLength;
        sizeLabel = formatBytes(buf.byteLength);
      } else if (input.contentText !== undefined) {
        const effectiveInlineMax =
          opts?.maxBytes !== undefined
            ? Math.min(MAX_ATTACH_FILE_BYTES, opts.maxBytes)
            : MAX_ATTACH_FILE_BYTES;
        const buf = Buffer.from(input.contentText, 'utf-8');
        if (buf.byteLength > effectiveInlineMax) {
          throw new PharosStoreError(`File exceeds ${formatBytes(effectiveInlineMax)} limit`, 413);
        }
        writeBufferAtomicallyToStorage(this.paths.filesDir, storageKey, buf);
        sizeBytes = buf.byteLength;
        sizeLabel = formatBytes(buf.byteLength);
      }
    }

    return this.withTransaction(() => {
      const existing = input.id
        ? (this.db
            .prepare(
              'SELECT project_id, folder, certainty, preview_sections_json, storage_key, location_type, location FROM files WHERE id = ?',
            )
            .get(input.id) as
            | {
                project_id: string;
                folder: string;
                certainty: string;
                preview_sections_json: string;
                storage_key: string | null;
                location_type: string | null;
                location: string | null;
              }
            | undefined)
        : undefined;
      if (existing && existing.project_id !== project.id) {
        throw new PharosStoreError(`File "${input.id}" belongs to a different project`, 409);
      }
      const folder = input.topic ?? input.folder ?? existing?.folder ?? 'Files';
      const certainty = input.certainty ?? existing?.certainty ?? 'confirmed';
      const previewSectionsJson =
        input.previewSections !== undefined
          ? JSON.stringify(input.previewSections)
          : (existing?.preview_sections_json ?? '[]');
      const hasAnyStoredBytes = Boolean(storageKey || existing?.storage_key);
      const location =
        inputLocation !== undefined ? inputLocation : existing?.location?.trim() || null;
      const locationType: FileLocationType | null =
        input.locationType !== undefined
          ? input.locationType
          : inputLocation !== undefined
            ? inferFileLocationType(inputLocation, hasAnyStoredBytes)
            : ((existing?.location_type as FileLocationType | null) ??
              (hasAnyStoredBytes ? 'attached' : null));

      if (locationType || location) {
        const locCheck = validateFileLocation(locationType ?? undefined, location);
        if (!locCheck.ok) {
          throw new PharosStoreError(locCheck.error, 400);
        }
      }

      const newGeneration = randomBytes(12).toString('hex');
      this.db
        .prepare(
          `INSERT INTO files (id, project_id, name, folder, file_type, mime_type, size_bytes, size_label, storage_key, location_type, location, certainty, summary, preview_sections_json, updated_at, generation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             folder = excluded.folder,
             file_type = excluded.file_type,
             mime_type = excluded.mime_type,
             size_bytes = COALESCE(excluded.size_bytes, files.size_bytes),
             size_label = excluded.size_label,
             storage_key = COALESCE(excluded.storage_key, files.storage_key),
             location_type = excluded.location_type,
             location = excluded.location,
             certainty = excluded.certainty,
             summary = excluded.summary,
             preview_sections_json = excluded.preview_sections_json,
             updated_at = excluded.updated_at,
             generation = CASE WHEN excluded.storage_key IS NOT NULL THEN excluded.generation ELSE COALESCE(files.generation, excluded.generation) END`,
        )
        .run(
          fileId,
          project.id,
          input.name,
          folder,
          fileType,
          mimeType,
          sizeBytes,
          sizeLabel,
          storageKey,
          locationType,
          location,
          certainty,
          input.summary,
          previewSectionsJson,
          now,
          newGeneration,
        );

      if (input.linkDocumentId) {
        const docRow = this.db
          .prepare('SELECT sources_json FROM documents WHERE id = ? AND project_id = ?')
          .get(input.linkDocumentId, project.id) as { sources_json: string } | undefined;
        if (docRow) {
          const sources = new Set(safeJsonParse<string[]>(docRow.sources_json, []));
          sources.add(fileId);
          this.db
            .prepare('UPDATE documents SET sources_json = ?, updated_at = ? WHERE id = ?')
            .run(JSON.stringify([...sources]), now, input.linkDocumentId);
        }
      }

      if (input.linkItemId) {
        const itemRow = this.db
          .prepare('SELECT evidence_json FROM items WHERE id = ? AND project_id = ?')
          .get(input.linkItemId, project.id) as { evidence_json: string } | undefined;
        if (itemRow) {
          const evidence = new Set(safeJsonParse<string[]>(itemRow.evidence_json, []));
          evidence.add(fileId);
          this.db
            .prepare('UPDATE items SET evidence_json = ?, updated_at = ? WHERE id = ?')
            .run(JSON.stringify([...evidence]), now, input.linkItemId);
        }
      }

      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id);

      const saved = this.db
        .prepare('SELECT * FROM files WHERE id = ?')
        .get(fileId) as unknown as RawFileRow;
      return this.mapFile(saved);
    });
  }

  askDecision(
    rawInput: AskDecisionInput,
    opts?: { forbidClosingOpenDecision?: boolean; forbidModifyingResolvedDecision?: boolean },
  ): Decision {
    const input = AskDecisionInputSchema.parse(rawInput);
    const project = this.resolveProject(input.projectId);
    const decId = input.id ?? makeId('dec');
    const now = nowIso();
    const rec = input.options.find((o) => o.recommended)?.id ?? null;

    if (input.chosenOptionId && !input.options.some((o) => o.id === input.chosenOptionId)) {
      throw new PharosStoreError(`chosenOptionId "${input.chosenOptionId}" is not in options`, 400);
    }

    return this.withTransaction(() => {
      const existingAny = input.id
        ? (this.db
            .prepare(
              `SELECT project_id, document_id, stage_id, sources_json, status,
                      options_json, chosen_option, decided_by, owner_note
               FROM decisions WHERE id = ?`,
            )
            .get(input.id) as
            | {
                project_id: string;
                document_id: string | null;
                stage_id: string | null;
                sources_json: string;
                status: string;
                options_json: string;
                chosen_option: string | null;
                decided_by: string | null;
                owner_note: string | null;
              }
            | undefined)
        : undefined;
      if (existingAny && existingAny.project_id !== project.id) {
        throw new PharosStoreError(`Decision "${input.id}" belongs to a different project`, 409);
      }
      const existing = existingAny;

      // Preserve owner/recorded answers when updating an already-resolved decision card.
      let status: Decision['status'];
      let chosenOption: string | null;
      let decidedBy: string | null;
      let ownerNote: string | null;
      if (existing && existing.status !== 'open') {
        if (opts?.forbidModifyingResolvedDecision) {
          throw new PharosStoreError(
            `Cannot modify resolved decision "${decId}" over MCP; create a new decision card instead.`,
            409,
          );
        }
        if (input.status !== undefined && input.status !== existing.status) {
          throw new PharosStoreError(
            `Cannot change status of already ${existing.status} decision "${decId}" to "${input.status}" via ask_decision; only the owner can update a resolved decision in Pharos.`,
            409,
          );
        }
        if (
          input.chosenOptionId !== undefined &&
          input.chosenOptionId !== existing.chosen_option
        ) {
          throw new PharosStoreError(
            `Cannot overwrite chosen option on resolved decision "${decId}" via ask_decision.`,
            409,
          );
        }
        if (
          input.decidedBy !== undefined &&
          input.decidedBy !== existing.decided_by
        ) {
          throw new PharosStoreError(
            `Cannot change decidedBy on resolved decision "${decId}" via ask_decision.`,
            409,
          );
        }
        if (
          input.ownerNote !== undefined &&
          input.ownerNote !== (existing.owner_note ?? undefined)
        ) {
          throw new PharosStoreError(
            `Cannot overwrite owner note on resolved decision "${decId}" via ask_decision.`,
            409,
          );
        }
        const prevOptions = safeJsonParse<
          Array<{ id?: string; label?: string; summary?: string; tradeoff?: string; recommended?: boolean }>
        >(existing.options_json, []);
        const optionsAltered =
          prevOptions.length !== input.options.length ||
          prevOptions.some((prevOpt, idx) => {
            const nextOpt = input.options[idx];
            if (!nextOpt || typeof prevOpt.id !== 'string') return true;
            return (
              nextOpt.id !== prevOpt.id ||
              nextOpt.label !== prevOpt.label ||
              nextOpt.summary !== prevOpt.summary ||
              (nextOpt.tradeoff ?? null) !== (prevOpt.tradeoff ?? null) ||
              Boolean(nextOpt.recommended) !== Boolean(prevOpt.recommended)
            );
          });
        if (optionsAltered) {
          throw new PharosStoreError(
            `Cannot alter or remove existing options on resolved decision "${decId}" via ask_decision; create a new decision card instead.`,
            409,
          );
        }
        status = existing.status as Decision['status'];
        chosenOption = existing.chosen_option;
        decidedBy = existing.decided_by;
        ownerNote = existing.owner_note;
      } else {
        if (
          opts?.forbidClosingOpenDecision &&
          existing?.status === 'open' &&
          input.status !== undefined &&
          input.status !== 'open'
        ) {
          throw new PharosStoreError(
            `Agents cannot close open decision "${decId}" over MCP; only the owner can answer open decisions in Pharos.`,
            409,
          );
        }
        status = input.status ?? 'open';
        chosenOption = input.chosenOptionId ?? null;
        decidedBy = status === 'open' ? null : (input.decidedBy ?? 'agent');
        ownerNote = input.ownerNote ?? existing?.owner_note ?? null;
      }

      const resolvedDocId =
        input.documentId !== undefined ? input.documentId : (existing?.document_id ?? null);

      const linkedDoc = resolvedDocId
        ? (this.db
            .prepare('SELECT id, sources_json FROM documents WHERE id = ? AND project_id = ?')
            .get(resolvedDocId, project.id) as { id: string; sources_json: string } | undefined)
        : undefined;
      if (input.documentId && !linkedDoc) {
        throw new PharosStoreError(`Document not found in project: ${input.documentId}`, 404);
      }

      const documentChanged =
        input.documentId !== undefined && input.documentId !== (existing?.document_id ?? null);
      const existingSources = existing ? safeJsonParse<string[]>(existing.sources_json, []) : [];
      let resolvedSources: string[];
      if (input.sourceFileIds !== undefined) {
        resolvedSources = input.sourceFileIds;
      } else if (documentChanged) {
        resolvedSources = linkedDoc ? safeJsonParse<string[]>(linkedDoc.sources_json, []) : [];
      } else if (existingSources.length > 0) {
        resolvedSources = existingSources;
      } else if (linkedDoc) {
        resolvedSources = safeJsonParse<string[]>(linkedDoc.sources_json, []);
      } else {
        resolvedSources = [];
      }

      let resolvedStageId: string | null =
        input.stageId !== undefined ? input.stageId : (existing?.stage_id ?? null);
      if (input.stageId !== undefined && input.stageId !== null) {
        this.assertStageOwnedByProjectInTx(input.stageId, project.id);
      }
      if (input.stageId === undefined && !resolvedStageId && linkedDoc) {
        const linkedItems = this.db
          .prepare(
            'SELECT stage_id, related_docs_json FROM items WHERE project_id = ? AND archived_at IS NULL',
          )
          .all(project.id) as Array<{ stage_id: string | null; related_docs_json: string }>;
        const stageIds = new Set<string>();
        for (const item of linkedItems) {
          if (!item.stage_id) continue;
          const docs = safeJsonParse<string[]>(item.related_docs_json, []);
          if (docs.includes(linkedDoc.id)) stageIds.add(item.stage_id);
        }
        if (stageIds.size === 1) {
          resolvedStageId = [...stageIds][0]!;
        }
      }

      this.db
        .prepare(
          `INSERT INTO decisions (id, project_id, document_id, stage_id, title, context, options_json, recommendation, status, chosen_option, decided_by, owner_note, sources_json, due_date, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             document_id = excluded.document_id,
             stage_id = excluded.stage_id,
             title = excluded.title,
             context = excluded.context,
             options_json = excluded.options_json,
             recommendation = excluded.recommendation,
             status = excluded.status,
             chosen_option = excluded.chosen_option,
             decided_by = excluded.decided_by,
             owner_note = excluded.owner_note,
             sources_json = excluded.sources_json,
             due_date = excluded.due_date,
             updated_at = excluded.updated_at`,
        )
        .run(
          decId,
          project.id,
          resolvedDocId,
          resolvedStageId,
          input.title,
          input.context,
          JSON.stringify(input.options),
          rec,
          status,
          chosenOption,
          decidedBy,
          ownerNote,
          JSON.stringify(resolvedSources),
          input.dueDate ?? null,
          now,
        );

      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id);

      let saved = this.db
        .prepare('SELECT * FROM decisions WHERE id = ?')
        .get(decId) as unknown as RawDecisionRow;
      // An agent recording the answer to a decision that was waiting: same rule as the owner's
      if (existing?.status === 'open' && status !== 'open') {
        this.resolveOwnerNotesForDecisionInTx(saved, now);
        // Re-read after auto-resolving owner notes so the returned decision matches persisted state.
        saved = this.db
          .prepare('SELECT * FROM decisions WHERE id = ?')
          .get(decId) as unknown as RawDecisionRow;
      }
      return this.mapDecision(saved);
    });
  }

  // ── Mention Groups & Inline @tag Recipient Resolution ────────────────────

  revokeSessionNonce(nonce: string, expiresAtSec: number): void {
    const nowSec = Math.floor(Date.now() / 1000);
    this.db.prepare('DELETE FROM revoked_sessions WHERE expires_at <= ?').run(nowSec);
    if (expiresAtSec <= nowSec) return;
    this.db
      .prepare('INSERT OR REPLACE INTO revoked_sessions (nonce, expires_at) VALUES (?, ?)')
      .run(nonce, expiresAtSec);
  }

  isSessionNonceRevoked(nonce: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
    const row = this.db
      .prepare('SELECT expires_at FROM revoked_sessions WHERE nonce = ?')
      .get(nonce) as { expires_at: number } | undefined;
    if (!row) return false;
    if (row.expires_at <= nowSec) {
      this.db.prepare('DELETE FROM revoked_sessions WHERE nonce = ?').run(nonce);
      return false;
    }
    return true;
  }

  private mapPasskeyRow(row: {
    id: string;
    credential_id: string;
    label: string;
    public_key_spki: string;
    cose_alg: number;
    sign_count: number;
    transports_json: string;
    aaguid: string | null;
    backed_up: number;
    owner_key_hash: string;
    created_at: string;
    last_used_at: string | null;
  }): PasskeyRecord {
    let transports: string[] = [];
    try {
      const parsed = JSON.parse(row.transports_json) as unknown;
      if (Array.isArray(parsed)) {
        transports = parsed.filter((t): t is string => typeof t === 'string');
      }
    } catch {
      transports = [];
    }
    return {
      id: row.id,
      credentialId: row.credential_id,
      label: row.label,
      publicKeySpki: row.public_key_spki,
      coseAlg: row.cose_alg,
      signCount: row.sign_count,
      transports,
      aaguid: row.aaguid ?? null,
      backedUp: Boolean(row.backed_up),
      ownerKeyHash: row.owner_key_hash ?? '',
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at ?? null,
    };
  }

  listPasskeys(): PasskeyRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, credential_id, label, public_key_spki, cose_alg, sign_count,
                transports_json, aaguid, backed_up, owner_key_hash, created_at, last_used_at
         FROM passkeys
         ORDER BY created_at DESC, id ASC`,
      )
      .all() as Array<{
      id: string;
      credential_id: string;
      label: string;
      public_key_spki: string;
      cose_alg: number;
      sign_count: number;
      transports_json: string;
      aaguid: string | null;
      backed_up: number;
      owner_key_hash: string;
      created_at: string;
      last_used_at: string | null;
    }>;
    return rows.map((r) => this.mapPasskeyRow(r));
  }

  getPasskeyByCredentialId(credentialId: string): PasskeyRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, credential_id, label, public_key_spki, cose_alg, sign_count,
                transports_json, aaguid, backed_up, owner_key_hash, created_at, last_used_at
         FROM passkeys
         WHERE credential_id = ?`,
      )
      .get(credentialId) as
      | {
          id: string;
          credential_id: string;
          label: string;
          public_key_spki: string;
          cose_alg: number;
          sign_count: number;
          transports_json: string;
          aaguid: string | null;
          backed_up: number;
          owner_key_hash: string;
          created_at: string;
          last_used_at: string | null;
        }
      | undefined;
    return row ? this.mapPasskeyRow(row) : null;
  }

  createPasskey(input: CreatePasskeyInput): PasskeyRecord {
    const existing = this.getPasskeyByCredentialId(input.credentialId);
    if (existing) {
      throw new PharosStoreError('This passkey is already registered.', 409);
    }
    const id = makeId('pk');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO passkeys (
           id, credential_id, label, public_key_spki, cose_alg, sign_count,
           transports_json, aaguid, backed_up, owner_key_hash, created_at, last_used_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        input.credentialId,
        input.label,
        input.publicKeySpki,
        input.coseAlg,
        input.signCount,
        JSON.stringify(input.transports),
        input.aaguid,
        input.backedUp ? 1 : 0,
        input.ownerKeyHash,
        now,
      );
    return {
      id,
      credentialId: input.credentialId,
      label: input.label,
      publicKeySpki: input.publicKeySpki,
      coseAlg: input.coseAlg,
      signCount: input.signCount,
      transports: [...input.transports],
      aaguid: input.aaguid,
      backedUp: input.backedUp,
      ownerKeyHash: input.ownerKeyHash,
      createdAt: now,
      lastUsedAt: null,
    };
  }

  updatePasskeyUsage(id: string, signCount: number, lastUsedAt: string, backedUp?: boolean): void {
    if (backedUp !== undefined) {
      this.db
        .prepare(
          `UPDATE passkeys
           SET sign_count = CASE WHEN ? > sign_count THEN ? ELSE sign_count END,
               last_used_at = ?,
               backed_up = ?
           WHERE id = ?`,
        )
        .run(signCount, signCount, lastUsedAt, backedUp ? 1 : 0, id);
      return;
    }
    this.db
      .prepare(
        `UPDATE passkeys
         SET sign_count = CASE WHEN ? > sign_count THEN ? ELSE sign_count END,
             last_used_at = ?
         WHERE id = ?`,
      )
      .run(signCount, signCount, lastUsedAt, id);
  }

  renamePasskey(id: string, label: string): PasskeyRecord {
    const clean = label.trim().slice(0, 60);
    if (!clean) {
      throw new PharosStoreError('Passkey label cannot be empty.', 400);
    }
    const result = this.db.prepare('UPDATE passkeys SET label = ? WHERE id = ?').run(clean, id);
    if (!result.changes) {
      throw new PharosStoreError(`Passkey not found: ${id}`, 404);
    }
    const row = this.db
      .prepare(
        `SELECT id, credential_id, label, public_key_spki, cose_alg, sign_count,
                transports_json, aaguid, backed_up, owner_key_hash, created_at, last_used_at
         FROM passkeys
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          credential_id: string;
          label: string;
          public_key_spki: string;
          cose_alg: number;
          sign_count: number;
          transports_json: string;
          aaguid: string | null;
          backed_up: number;
          owner_key_hash: string;
          created_at: string;
          last_used_at: string | null;
        }
      | undefined;
    if (!row) {
      throw new PharosStoreError(`Passkey not found: ${id}`, 404);
    }
    return this.mapPasskeyRow(row);
  }

  deletePasskey(id: string): DeletePasskeyResult {
    const result = this.db.prepare('DELETE FROM passkeys WHERE id = ?').run(id);
    if (!result.changes) {
      throw new PharosStoreError(`Passkey not found: ${id}`, 404);
    }
    return { deleted: true, id };
  }

  getMentionGroups(): MentionGroup[] {
    return readMentionGroups(this.paths.homeDir);
  }

  saveMentionGroups(rawInput: UpdateMentionGroupsInput): MentionGroup[] {
    return writeMentionGroups(this.paths.homeDir, rawInput);
  }

  private readUiPreferencesRow(): UiPreferencesResult {
    const row = this.db
      .prepare('SELECT value_json, revision FROM workspace_settings WHERE key = ?')
      .get('ui_preferences') as { value_json: string; revision?: number } | undefined;
    if (!row) {
      return {
        preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {}),
        persisted: false,
        revision: 0,
        epoch: this.instanceEpoch,
      };
    }
    const storedRev =
      typeof row.revision === 'number' && Number.isFinite(row.revision) && row.revision >= 1
        ? Math.trunc(row.revision)
        : 1;
    try {
      const parsed = JSON.parse(row.value_json) as unknown;
      const recovered = recoverStoredUiPreferences(parsed);
      if (recovered.hadValidField) {
        return {
          preferences: recovered.preferences,
          persisted: true,
          revision: storedRev,
          epoch: this.instanceEpoch,
        };
      }
    } catch {
      // Fall back safely to defaults on corrupted JSON while preserving storedRev for monotonic writes
    }
    return {
      preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {}),
      persisted: false,
      revision: storedRev,
      epoch: this.instanceEpoch,
    };
  }

  getUiPreferences(): UiPreferencesResult {
    return this.readUiPreferencesRow();
  }

  updateUiPreferences(
    rawInput: UpdateUiPreferencesInput,
    options?: UpdateUiPreferencesOptions,
  ): UpdateUiPreferencesResult {
    const patch = UpdateUiPreferencesInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const current = this.readUiPreferencesRow();
      if (options?.ifAbsent && current.persisted) {
        return { ...current, changed: false };
      }
      const next = mergeUiPreferences(current.preferences, patch);
      const nextRevision = Math.max(current.revision, 0) + 1;
      this.db
        .prepare(
          `INSERT INTO workspace_settings (key, value_json, revision, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             revision = excluded.revision,
             updated_at = excluded.updated_at`,
        )
        .run('ui_preferences', JSON.stringify(next), nextRevision, nowIso());
      return {
        preferences: next,
        persisted: true,
        revision: nextRevision,
        epoch: this.instanceEpoch,
        changed: true,
      };
    });
  }

  /**
   * Reads the stored review policy. Only an exact stored `strict` or `solo` counts; no row,
   * damaged JSON, or an unknown value all read as `strict`, so a bad row never loosens review.
   */
  private readWorkspaceReviewModeRow(): WorkspaceReviewModeResult & {
    row: 'missing' | 'damaged' | 'valid';
  } {
    const row = this.db
      .prepare('SELECT value_json, updated_at FROM workspace_settings WHERE key = ?')
      .get(WORKSPACE_REVIEW_MODE_KEY) as { value_json?: unknown; updated_at?: unknown } | undefined;
    if (!row) {
      return { reviewMode: DEFAULT_WORKSPACE_REVIEW_MODE, updatedAt: null, row: 'missing' };
    }
    let stored: WorkspaceReviewMode | null = null;
    if (typeof row.value_json === 'string') {
      try {
        stored = parseStoredWorkspaceReviewMode(JSON.parse(row.value_json) as unknown);
      } catch {
        stored = null;
      }
    }
    if (!stored) {
      return { reviewMode: DEFAULT_WORKSPACE_REVIEW_MODE, updatedAt: null, row: 'damaged' };
    }
    return {
      reviewMode: stored,
      updatedAt: typeof row.updated_at === 'string' && row.updated_at ? row.updated_at : null,
      row: 'valid',
    };
  }

  getWorkspaceReviewMode(): WorkspaceReviewModeResult {
    const { reviewMode, updatedAt } = this.readWorkspaceReviewModeRow();
    return { reviewMode, updatedAt };
  }

  /** Owner-only write (`PUT /api/settings/review-mode`); nothing else in the store calls this. */
  setWorkspaceReviewMode(rawMode: WorkspaceReviewMode): SetWorkspaceReviewModeResult {
    const next = WorkspaceReviewModeSchema.parse(rawMode);
    return this.withTransaction(() => {
      const current = this.readWorkspaceReviewModeRow();
      const changed = current.reviewMode !== next;
      // A workspace that never chose a mode stays untouched when the owner re-selects the default.
      if (!changed && current.row !== 'damaged') {
        return { reviewMode: current.reviewMode, updatedAt: current.updatedAt, changed: false };
      }
      const updatedAt = nowIso();
      this.db
        .prepare(
          `INSERT INTO workspace_settings (key, value_json, revision, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             revision = workspace_settings.revision + 1,
             updated_at = excluded.updated_at`,
        )
        .run(WORKSPACE_REVIEW_MODE_KEY, JSON.stringify({ reviewMode: next }), updatedAt);
      return { reviewMode: next, updatedAt, changed };
    });
  }

  private collectProjectKnownTargets(projectId: string): string[] {
    const names: string[] = [];
    const pushTarget = (raw: string | null | undefined) => {
      const clean = raw?.trim();
      if (!clean) return;
      const parsed = parseAgentIdentity(clean);
      if (parsed.orchestrator && parsed.baseHandle) {
        names.push(parsed.baseHandle);
      } else {
        names.push(clean);
      }
    };

    // 1. Project-local people & agents (assignee, claimant, reviewers)
    const localRows = this.db
      .prepare('SELECT assignee, claimed_by, reviewer, reviewers_json FROM items WHERE project_id = ?')
      .all(projectId) as unknown as Array<{
      assignee: string | null;
      claimed_by: string | null;
      reviewer: string | null;
      reviewers_json: string | null;
    }>;
    for (const r of localRows) {
      pushTarget(r.assignee);
      pushTarget(r.claimed_by);
      for (const rev of parseReviewers(r.reviewers_json, r.reviewer)) {
        pushTarget(rev);
      }
    }

    // 2. Workspace-wide connected agents (matching Connected agents across all projects)
    const wsItemRows = this.db
      .prepare('SELECT assignee, claimed_by, created_by, reviewer, reviewers_json FROM items')
      .all() as unknown as Array<{
      assignee: string | null;
      claimed_by: string | null;
      created_by: string | null;
      reviewer: string | null;
      reviewers_json: string | null;
    }>;
    const claimantHandles = new Set<string>();
    for (const r of wsItemRows) {
      if (r.claimed_by && !isReservedOwnerIdentity(r.claimed_by)) {
        pushTarget(r.claimed_by);
        const h = parseAgentIdentity(r.claimed_by).baseHandle;
        if (h) claimantHandles.add(h);
      }
      if (isRecognizedAgentName(r.assignee)) pushTarget(r.assignee);
      if (isRecognizedAgentName(r.created_by)) pushTarget(r.created_by);
      for (const rev of parseReviewers(r.reviewers_json, r.reviewer)) {
        if (isRecognizedAgentName(rev)) pushTarget(rev);
      }
    }

    const pushCommentAuthorIfAgent = (author: string | null | undefined) => {
      const clean = author?.trim();
      if (!clean || isReservedOwnerIdentity(clean)) return;
      const base = parseAgentIdentity(clean).baseHandle;
      if (isRecognizedAgentName(clean) || (base && claimantHandles.has(base))) {
        pushTarget(clean);
      }
    };

    const itemCommentAuthors = this.db
      .prepare('SELECT DISTINCT author FROM item_comments')
      .all() as unknown as Array<{ author: string }>;
    for (const row of itemCommentAuthors) {
      pushCommentAuthorIfAgent(row.author);
    }

    const docCommentRows = this.db
      .prepare("SELECT comments_json FROM documents WHERE comments_json IS NOT NULL AND comments_json != '[]'")
      .all() as unknown as Array<{ comments_json: string }>;
    for (const row of docCommentRows) {
      for (const c of safeJsonParse<DocumentComment[]>(row.comments_json, [])) {
        pushCommentAuthorIfAgent(c.author);
      }
    }

    const decCommentRows = this.db
      .prepare("SELECT comments_json FROM decisions WHERE comments_json IS NOT NULL AND comments_json != '[]'")
      .all() as unknown as Array<{ comments_json: string }>;
    for (const row of decCommentRows) {
      for (const c of safeJsonParse<DecisionComment[]>(row.comments_json, [])) {
        pushCommentAuthorIfAgent(c.author);
      }
    }

    return uniqueNames(names);
  }

  private resolveCommentRecipientInTx(opts: {
    projectId: string;
    author: string;
    body: string;
    explicitTo?: string | null;
    itemRow?: Pick<RawItemRow, 'assignee' | 'claimed_by' | 'reviewer' | 'reviewers_json'>;
  }): string | undefined {
    if (opts.explicitTo === null) return undefined;
    if (typeof opts.explicitTo === 'string' && opts.explicitTo.trim()) {
      return formatRecipientTargets(parseRecipientTargets(opts.explicitTo));
    }
    // Fast-path plain notes with zero @handle tokens — avoids scanning workspace tables unnecessarily
    if (extractMentionTokens(opts.body).length === 0) {
      return undefined;
    }
    const reviewers = opts.itemRow
      ? parseReviewers(opts.itemRow.reviewers_json, opts.itemRow.reviewer)
      : undefined;
    const resolved = resolveMentions(opts.body, {
      author: opts.author,
      reviewers,
      assignee: opts.itemRow?.assignee ?? undefined,
      claimedBy: opts.itemRow?.claimed_by ?? undefined,
      knownTargets: this.collectProjectKnownTargets(opts.projectId),
      groups: this.getMentionGroups(),
    });
    return resolved.to;
  }

  // ── Viewer Interactive Mutations ───────────────────────────────────────────

  addItemComment(
    itemId: string,
    rawInput: CreateItemCommentInput,
    author = 'owner',
  ): { comment: ItemComment; projectId: string } {
    const input = CreateItemCommentInputSchema.parse(rawInput);
    const itemRow = this.db
      .prepare('SELECT id, project_id, assignee, claimed_by, reviewer, reviewers_json FROM items WHERE id = ?')
      .get(itemId) as
      | (Pick<RawItemRow, 'assignee' | 'claimed_by' | 'reviewer' | 'reviewers_json'> & {
          id: string;
          project_id: string;
        })
      | undefined;
    if (!itemRow) {
      throw new PharosStoreError(`Item not found: ${itemId}`, 404);
    }

    const resolvedTo = this.resolveCommentRecipientInTx({
      projectId: itemRow.project_id,
      author,
      body: input.body,
      explicitTo: input.to,
      itemRow,
    });
    const id = makeId('cmt');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO item_comments (id, item_id, author, recipient, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, itemId, author, resolvedTo ?? null, input.body, now);

    const saved = this.db
      .prepare('SELECT * FROM item_comments WHERE id = ?')
      .get(id) as unknown as RawItemCommentRow;
    return {
      comment: this.mapItemComment(saved),
      projectId: itemRow.project_id,
    };
  }

  addDocumentComment(
    documentId: string,
    rawInput: CreateDocumentCommentInput,
    author = 'owner',
  ): { comment: DocumentComment; projectId: string } {
    const input = CreateDocumentCommentInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const docRow = this.db
        .prepare('SELECT id, project_id, comments_json FROM documents WHERE id = ?')
        .get(documentId) as { id: string; project_id: string; comments_json: string } | undefined;
      if (!docRow) {
        throw new PharosStoreError(`Document not found: ${documentId}`, 404);
      }

      const resolvedTo = this.resolveCommentRecipientInTx({
        projectId: docRow.project_id,
        author,
        body: input.body,
        explicitTo: input.to,
      });
      const now = nowIso();
      const comment: DocumentComment = {
        id: makeId('cmt'),
        documentId,
        author,
        ...(resolvedTo ? { to: resolvedTo } : {}),
        body: input.body,
        createdAt: now,
      };
      const existing = safeJsonParse<DocumentComment[]>(docRow.comments_json, []);
      existing.push(comment);
      this.db
        .prepare('UPDATE documents SET comments_json = ? WHERE id = ?')
        .run(JSON.stringify(existing), documentId);

      return { comment, projectId: docRow.project_id };
    });
  }

  addDecisionComment(
    decisionId: string,
    rawInput: CreateDocumentCommentInput,
    author = 'owner',
  ): { comment: DecisionComment; projectId: string } {
    const input = CreateDocumentCommentInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const row = this.db
        .prepare('SELECT id, project_id, comments_json FROM decisions WHERE id = ?')
        .get(decisionId) as { id: string; project_id: string; comments_json: string } | undefined;
      if (!row) {
        throw new PharosStoreError(`Decision not found: ${decisionId}`, 404);
      }
      const resolvedTo = this.resolveCommentRecipientInTx({
        projectId: row.project_id,
        author,
        body: input.body,
        explicitTo: input.to,
      });
      const comment: DecisionComment = {
        id: makeId('cmt'),
        decisionId,
        author,
        ...(resolvedTo ? { to: resolvedTo } : {}),
        body: input.body,
        createdAt: nowIso(),
      };
      const existing = safeJsonParse<DecisionComment[]>(row.comments_json, []);
      existing.push(comment);
      this.db
        .prepare('UPDATE decisions SET comments_json = ? WHERE id = ?')
        .run(JSON.stringify(existing), decisionId);
      return { comment, projectId: row.project_id };
    });
  }

  private resolveCommentInTx(
    commentId: string,
    resolvedBy: string,
    now: string,
    expectedProjectId?: string,
  ): ResolvedCommentResult {
    const itemCommentRow = this.db
      .prepare(
        `SELECT c.id, c.item_id, c.resolved_at, c.resolved_by, i.project_id
         FROM item_comments c
         JOIN items i ON i.id = c.item_id
         WHERE c.id = ?`,
      )
      .get(commentId) as
      | {
          id: string;
          item_id: string;
          resolved_at: string | null;
          resolved_by: string | null;
          project_id: string;
        }
      | undefined;

    if (itemCommentRow) {
      if (expectedProjectId && itemCommentRow.project_id !== expectedProjectId) {
        throw new PharosStoreError(
          `Comment "${commentId}" does not belong to project "${expectedProjectId}"`,
          400,
        );
      }
      const resolvedAt = itemCommentRow.resolved_at ?? now;
      const resolver = itemCommentRow.resolved_by ?? resolvedBy;
      this.db
        .prepare('UPDATE item_comments SET resolved_at = ?, resolved_by = ? WHERE id = ?')
        .run(resolvedAt, resolver, commentId);
      return {
        commentId,
        targetKind: 'item',
        targetId: itemCommentRow.item_id,
        projectId: itemCommentRow.project_id,
        resolvedAt,
        resolvedBy: resolver,
      };
    }

    const docCandidates = this.db
      .prepare(
        'SELECT id, project_id, comments_json FROM documents WHERE instr(comments_json, ?) > 0',
      )
      .all(commentId) as unknown as Array<{
      id: string;
      project_id: string;
      comments_json: string;
    }>;

    for (const docRow of docCandidates) {
      const comments = safeJsonParse<DocumentComment[]>(docRow.comments_json, []);
      const idx = comments.findIndex((c) => c.id === commentId);
      if (idx === -1) continue;
      if (expectedProjectId && docRow.project_id !== expectedProjectId) {
        throw new PharosStoreError(
          `Comment "${commentId}" does not belong to project "${expectedProjectId}"`,
          400,
        );
      }
      const target = comments[idx]!;
      const resolvedAt = target.resolvedAt ?? now;
      const resolver = target.resolvedBy ?? resolvedBy;
      comments[idx] = { ...target, resolvedAt, resolvedBy: resolver };
      this.db
        .prepare('UPDATE documents SET comments_json = ? WHERE id = ?')
        .run(JSON.stringify(comments), docRow.id);
      return {
        commentId,
        targetKind: 'document',
        targetId: docRow.id,
        projectId: docRow.project_id,
        resolvedAt,
        resolvedBy: resolver,
      };
    }

    const decisionCandidates = this.db
      .prepare(
        'SELECT id, project_id, comments_json FROM decisions WHERE instr(comments_json, ?) > 0',
      )
      .all(commentId) as unknown as Array<{
      id: string;
      project_id: string;
      comments_json: string;
    }>;
    for (const row of decisionCandidates) {
      const comments = safeJsonParse<DecisionComment[]>(row.comments_json, []);
      const idx = comments.findIndex((c) => c.id === commentId);
      if (idx === -1) continue;
      if (expectedProjectId && row.project_id !== expectedProjectId) {
        throw new PharosStoreError(
          `Comment "${commentId}" does not belong to project "${expectedProjectId}"`,
          400,
        );
      }
      const target = comments[idx]!;
      const resolvedAt = target.resolvedAt ?? now;
      const resolver = target.resolvedBy ?? resolvedBy;
      comments[idx] = { ...target, resolvedAt, resolvedBy: resolver };
      this.db
        .prepare('UPDATE decisions SET comments_json = ? WHERE id = ?')
        .run(JSON.stringify(comments), row.id);
      return {
        commentId,
        targetKind: 'decision',
        targetId: row.id,
        projectId: row.project_id,
        resolvedAt,
        resolvedBy: resolver,
      };
    }

    throw new PharosStoreError(`Comment not found: ${commentId}`, 404);
  }

  resolveComment(
    commentId: string,
    rawInput: ResolveCommentInput = {},
    defaultResolver = 'owner',
  ): ResolvedCommentResult {
    const input = ResolveCommentInputSchema.parse(rawInput);
    const resolvedBy = input.resolvedBy ?? defaultResolver;
    const now = nowIso();
    return this.withTransaction(() => this.resolveCommentInTx(commentId, resolvedBy, now));
  }

  updateComment(
    commentId: string,
    rawInput: UpdateCommentInput,
    actor = 'owner',
  ): UpdatedCommentResult {
    const input = UpdateCommentInputSchema.parse(rawInput);
    const normalizedActor = actor.trim().toLowerCase();
    const now = nowIso();

    return this.withTransaction(() => {
      const itemCommentRow = this.db
        .prepare(
          `SELECT c.id, c.item_id, c.author, c.recipient, c.body, c.requires_ack, c.resolved_at, c.resolved_by, c.created_at, c.updated_at, i.project_id, i.assignee, i.claimed_by, i.reviewer, i.reviewers_json
           FROM item_comments c
           JOIN items i ON i.id = c.item_id
           WHERE c.id = ?`,
        )
        .get(commentId) as
        | (RawItemCommentRow &
            Pick<RawItemRow, 'assignee' | 'claimed_by' | 'reviewer' | 'reviewers_json'> & {
              project_id: string;
            })
        | undefined;

      if (itemCommentRow) {
        if (itemCommentRow.author.trim().toLowerCase() !== normalizedActor) {
          throw new PharosStoreError('Only your own comments can be edited', 403);
        }
        const nextRecipient =
          input.to !== undefined
            ? this.resolveCommentRecipientInTx({
                projectId: itemCommentRow.project_id,
                author: itemCommentRow.author,
                body: input.body,
                explicitTo: input.to,
                itemRow: itemCommentRow,
              })
            : (itemCommentRow.recipient ?? undefined);
        this.db
          .prepare('UPDATE item_comments SET body = ?, recipient = ?, updated_at = ? WHERE id = ?')
          .run(input.body, nextRecipient ?? null, now, commentId);
        const saved = this.db
          .prepare('SELECT * FROM item_comments WHERE id = ?')
          .get(commentId) as unknown as RawItemCommentRow;
        return {
          commentId,
          targetKind: 'item',
          targetId: itemCommentRow.item_id,
          projectId: itemCommentRow.project_id,
          comment: this.mapItemComment(saved),
        };
      }

      const docCandidates = this.db
        .prepare(
          'SELECT id, project_id, comments_json FROM documents WHERE instr(comments_json, ?) > 0',
        )
        .all(commentId) as unknown as Array<{
        id: string;
        project_id: string;
        comments_json: string;
      }>;
      for (const docRow of docCandidates) {
        const comments = safeJsonParse<DocumentComment[]>(docRow.comments_json, []);
        const idx = comments.findIndex((c) => c.id === commentId);
        if (idx === -1) continue;
        const target = comments[idx]!;
        if (target.author.trim().toLowerCase() !== normalizedActor) {
          throw new PharosStoreError('Only your own comments can be edited', 403);
        }
        const nextTo =
          input.to !== undefined
            ? this.resolveCommentRecipientInTx({
                projectId: docRow.project_id,
                author: target.author,
                body: input.body,
                explicitTo: input.to,
              })
            : target.to;
        const { to: _prevDocTo, ...docRest } = target;
        const nextComment: DocumentComment = {
          ...docRest,
          body: input.body,
          ...(nextTo ? { to: nextTo } : {}),
          updatedAt: now,
        };
        comments[idx] = nextComment;
        this.db
          .prepare('UPDATE documents SET comments_json = ? WHERE id = ?')
          .run(JSON.stringify(comments), docRow.id);
        return {
          commentId,
          targetKind: 'document',
          targetId: docRow.id,
          projectId: docRow.project_id,
          comment: nextComment,
        };
      }

      const decisionCandidates = this.db
        .prepare(
          'SELECT id, project_id, comments_json FROM decisions WHERE instr(comments_json, ?) > 0',
        )
        .all(commentId) as unknown as Array<{
        id: string;
        project_id: string;
        comments_json: string;
      }>;
      for (const row of decisionCandidates) {
        const comments = safeJsonParse<DecisionComment[]>(row.comments_json, []);
        const idx = comments.findIndex((c) => c.id === commentId);
        if (idx === -1) continue;
        const target = comments[idx]!;
        if (target.author.trim().toLowerCase() !== normalizedActor) {
          throw new PharosStoreError('Only your own comments can be edited', 403);
        }
        const nextTo =
          input.to !== undefined
            ? this.resolveCommentRecipientInTx({
                projectId: row.project_id,
                author: target.author,
                body: input.body,
                explicitTo: input.to,
              })
            : target.to;
        const { to: _prevDecTo, ...decRest } = target;
        const nextComment: DecisionComment = {
          ...decRest,
          body: input.body,
          ...(nextTo ? { to: nextTo } : {}),
          updatedAt: now,
        };
        comments[idx] = nextComment;
        this.db
          .prepare('UPDATE decisions SET comments_json = ? WHERE id = ?')
          .run(JSON.stringify(comments), row.id);
        return {
          commentId,
          targetKind: 'decision',
          targetId: row.id,
          projectId: row.project_id,
          comment: nextComment,
        };
      }

      throw new PharosStoreError(`Comment not found: ${commentId}`, 404);
    });
  }

  createRequest(rawInput: CreateRequestInput): ReportRequest {
    const input = CreateRequestInputSchema.parse(rawInput);
    const project = this.resolveProject(input.projectId);
    const id = makeId('req');
    const now = nowIso();

    this.db
      .prepare(
        `INSERT INTO requests (id, project_id, document_id, target_folder, prompt, kind, status, reference_files_json, result_document_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, NULL, ?, ?)`,
      )
      .run(
        id,
        project.id,
        input.documentId ?? null,
        input.targetTopic ?? input.targetFolder,
        input.prompt,
        input.kind,
        JSON.stringify(input.referenceFileIds),
        now,
        now,
      );

    const saved = this.db
      .prepare('SELECT * FROM requests WHERE id = ?')
      .get(id) as unknown as RawRequestRow;
    return this.mapRequest(saved);
  }

  dismissRequest(requestId: string): ReportRequest {
    const row = this.db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId) as
      RawRequestRow | undefined;
    if (!row) throw new PharosStoreError(`Request not found: ${requestId}`, 404);
    const now = nowIso();
    this.db
      .prepare("UPDATE requests SET status = 'dismissed', updated_at = ? WHERE id = ?")
      .run(now, requestId);
    const updated = this.db
      .prepare('SELECT * FROM requests WHERE id = ?')
      .get(requestId) as unknown as RawRequestRow;
    return this.mapRequest(updated);
  }

  /**
   * When a decision leaves 'open', the owner has done what the notes pointing to it asked: every
   * unresolved comment addressed to the owner that points to the decision is resolved by 'pharos'
   * at the same time as the answer. A comment points to it when it is in the decision's own
   * thread; or it is on a task or report of the same project and its text holds the decision's id
   * or exact title; or it is on the report the decision is tied to and was written before the
   * answer. Comments for agents are left alone, and re-opening the decision reopens nothing.
   * `writtenBy` leaves later comments open: approving a list only settles what it was made from.
   */
  private resolveOwnerNotesForDecisionInTx(
    decision: RawDecisionRow,
    now: string,
    writtenBy = now,
  ): string[] {
    const resolvedIds: string[] = [];
    // Only auto-resolve owner-only notes; mixed handoffs like `@owner @codex` or `@all` keep pending
    // for the other recipients in list_inbox.
    const forOwner = (to: string | null | undefined, author?: string) =>
      isRecipientOwnerOnly(to, author);
    // A title only counts as a pointer when it is long enough not to match by chance ("Merge" would)
    const fullTitle = decision.title.trim();
    const title = fullTitle.length >= 20 && fullTitle.split(/\s+/).length >= 4 ? fullTitle : '';
    const mentions = (body: string) =>
      body.includes(decision.id) || (title.length > 0 && body.includes(title));

    // (a) the decision's own thread
    const ownRow = this.db
      .prepare('SELECT comments_json FROM decisions WHERE id = ?')
      .get(decision.id) as { comments_json: string | null } | undefined;
    const own = safeJsonParse<DecisionComment[]>(ownRow?.comments_json ?? '[]', []);
    let ownChanged = false;
    const nextOwn = own.map((c) => {
      if (c.resolvedAt || c.createdAt > writtenBy || !forOwner(c.to, c.author)) return c;
      ownChanged = true;
      resolvedIds.push(c.id);
      return { ...c, resolvedAt: now, resolvedBy: 'pharos' };
    });
    if (ownChanged) {
      this.db
        .prepare('UPDATE decisions SET comments_json = ? WHERE id = ?')
        .run(JSON.stringify(nextOwn), decision.id);
    }

    // (b) task comments in any project that name the decision (a merge question can be asked in
    // another project than the task that waits on it)
    const itemRows = this.db
      .prepare(
        `SELECT id, author, body, recipient FROM item_comments
         WHERE resolved_at IS NULL AND created_at <= ? AND (instr(body, ?) > 0 OR (? <> '' AND instr(body, ?) > 0))`,
      )
      .all(writtenBy, decision.id, title, title) as unknown as Array<{
      id: string;
      author: string;
      body: string;
      recipient: string | null;
    }>;
    const markItem = this.db.prepare(
      'UPDATE item_comments SET resolved_at = ?, resolved_by = ? WHERE id = ?',
    );
    for (const row of itemRows) {
      if (!forOwner(row.recipient, row.author) || !mentions(row.body)) continue;
      markItem.run(now, 'pharos', row.id);
      resolvedIds.push(row.id);
    }

    // (b) report comments in any project that name the decision, and (c) comments on the report
    // the decision is tied to, written before the answer
    const docRows = this.db
      .prepare(
        `SELECT id, comments_json FROM documents
         WHERE id = ? OR instr(comments_json, ?) > 0 OR (? <> '' AND instr(comments_json, ?) > 0)`,
      )
      // the title as it is written inside the saved JSON (quotes and backslashes escaped)
      .all(
        decision.document_id ?? '',
        decision.id,
        title,
        JSON.stringify(title).slice(1, -1),
      ) as unknown as Array<{
      id: string;
      comments_json: string | null;
    }>;
    for (const docRow of docRows) {
      const comments = safeJsonParse<DocumentComment[]>(docRow.comments_json ?? '[]', []);
      const tied = docRow.id === decision.document_id;
      let changed = false;
      const next = comments.map((c) => {
        if (c.resolvedAt || c.createdAt > writtenBy || !forOwner(c.to, c.author)) return c;
        if (!mentions(c.body) && !tied) return c;
        changed = true;
        resolvedIds.push(c.id);
        return { ...c, resolvedAt: now, resolvedBy: 'pharos' };
      });
      if (changed) {
        this.db
          .prepare('UPDATE documents SET comments_json = ? WHERE id = ?')
          .run(JSON.stringify(next), docRow.id);
      }
    }
    return resolvedIds;
  }

  answerDecision(decisionId: string, rawInput: AnswerDecisionInput): Decision {
    const input = AnswerDecisionInputSchema.parse(rawInput);
    const row = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(decisionId) as
      RawDecisionRow | undefined;
    if (!row) throw new PharosStoreError(`Decision not found: ${decisionId}`, 404);

    const options = safeJsonParse<DecisionOption[]>(row.options_json, []);
    if (!options.some((o) => o.id === input.chosenOptionId)) {
      throw new PharosStoreError(
        `Option "${input.chosenOptionId}" is not valid for decision ${decisionId}`,
        400,
      );
    }

    const now = nowIso();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE decisions
           SET status = 'decided', chosen_option = ?, decided_by = 'owner', owner_note = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.chosenOptionId, input.ownerNote?.trim() || null, now, decisionId);
      if (row.status === 'open') this.resolveOwnerNotesForDecisionInTx(row, now);
      this.clearOpenTidySuggestionInTx('decision_id', decisionId);
    });

    const updated = this.db
      .prepare('SELECT * FROM decisions WHERE id = ?')
      .get(decisionId) as unknown as RawDecisionRow;
    return this.mapDecision(updated);
  }

  deferDecision(decisionId: string, rawInput: DeferDecisionInput): Decision {
    const input = DeferDecisionInputSchema.parse(rawInput);
    const row = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(decisionId) as
      RawDecisionRow | undefined;
    if (!row) throw new PharosStoreError(`Decision not found: ${decisionId}`, 404);

    const now = nowIso();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE decisions
           SET status = 'deferred', chosen_option = NULL, decided_by = 'owner', owner_note = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.ownerNote?.trim() || null, now, decisionId);
      if (row.status === 'open') this.resolveOwnerNotesForDecisionInTx(row, now);
      this.clearOpenTidySuggestionInTx('decision_id', decisionId);
    });

    const updated = this.db
      .prepare('SELECT * FROM decisions WHERE id = ?')
      .get(decisionId) as unknown as RawDecisionRow;
    return this.mapDecision(updated);
  }

  declineDecision(decisionId: string, rawInput: DeclineDecisionInput): Decision {
    const input = DeclineDecisionInputSchema.parse(rawInput);
    const row = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(decisionId) as
      RawDecisionRow | undefined;
    if (!row) throw new PharosStoreError(`Decision not found: ${decisionId}`, 404);

    const now = nowIso();
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE decisions
           SET status = 'declined', chosen_option = NULL, decided_by = 'owner', owner_note = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.ownerNote?.trim() || null, now, decisionId);
      if (row.status === 'open') this.resolveOwnerNotesForDecisionInTx(row, now);
      this.clearOpenTidySuggestionInTx('decision_id', decisionId);
    });

    const updated = this.db
      .prepare('SELECT * FROM decisions WHERE id = ?')
      .get(decisionId) as unknown as RawDecisionRow;
    return this.mapDecision(updated);
  }

  reopenDecision(decisionId: string): Decision {
    const row = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(decisionId) as
      RawDecisionRow | undefined;
    if (!row) throw new PharosStoreError(`Decision not found: ${decisionId}`, 404);

    const now = nowIso();
    this.db
      .prepare(
        `UPDATE decisions
         SET status = 'open', chosen_option = NULL, decided_by = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, decisionId);

    const updated = this.db
      .prepare('SELECT * FROM decisions WHERE id = ?')
      .get(decisionId) as unknown as RawDecisionRow;
    return this.mapDecision(updated);
  }

  markProjectViewed(idOrSlug: string): {
    projectId: string;
    previousLastViewedAt: string | null;
    lastViewedAt: string;
  } {
    const project = this.resolveProject(idOrSlug);
    const previousLastViewedAt = project.lastViewedAt ?? null;
    const now = nowIso();
    this.db.prepare('UPDATE projects SET last_viewed_at = ? WHERE id = ?').run(now, project.id);
    return { projectId: project.id, previousLastViewedAt, lastViewedAt: now };
  }

  private nextProjectSortOrderInTx(): number {
    const row = this.db.prepare('SELECT MAX(sort_order) AS max_order FROM projects').get() as
      { max_order: number | null } | undefined;
    return row?.max_order === null || row?.max_order === undefined ? 0 : Number(row.max_order) + 1;
  }

  private uniqueProjectSlugInTx(name: string, projectId: string): string {
    const base = slugify(name) || `project-${projectId.slice(-4)}`;
    let candidate = base;
    let suffix = 0;
    while (this.db.prepare('SELECT id FROM projects WHERE slug = ?').get(candidate)) {
      suffix += 1;
      candidate =
        suffix === 1
          ? `${base}-${projectId.slice(-4)}`
          : `${base}-${projectId.slice(-4)}-${suffix}`;
    }
    return candidate;
  }

  createProject(rawInput: CreateProjectInput): Project {
    const input = CreateProjectInputSchema.parse(rawInput);
    const now = nowIso();
    return this.withTransaction(() => {
      const id = makeId('prj');
      const slug = this.uniqueProjectSlugInTx(input.name, id);
      const parentProjectId =
        input.parentProjectId !== undefined
          ? this.resolveValidParentProjectIdInTx(id, input.parentProjectId)
          : null;
      const sortOrder = this.nextProjectSortOrderInTx();
      const summary = input.summary ?? input.name;
      const goal = input.goal ?? summary;
      this.db
        .prepare(
          `INSERT INTO projects (
             id, name, slug, category, summary, goal, status, accent, icon,
             parent_project_id, pinned, archived_at, sort_order, section_name,
             current_stage_id, is_sample, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 0, ?)`,
        )
        .run(
          id,
          input.name,
          slug,
          input.category ?? 'General',
          summary,
          goal,
          input.status ?? 'on_track',
          input.accent ?? 'blue',
          input.icon ?? null,
          parentProjectId,
          input.pinned ? 1 : 0,
          sortOrder,
          input.sectionName ?? null,
          now,
        );
      return this.resolveProject(id);
    });
  }

  updateProject(idOrSlug: string, rawInput: UpdateProjectInput): Project {
    const input = UpdateProjectInputSchema.parse(rawInput);
    const now = nowIso();
    return this.withTransaction(() => {
      const existing = this.resolveProject(idOrSlug);
      const nextParentId =
        input.parentProjectId !== undefined
          ? this.resolveValidParentProjectIdInTx(existing.id, input.parentProjectId)
          : (existing.parentProjectId ?? null);

      const nextArchivedAt =
        input.archived === undefined
          ? (existing.archivedAt ?? null)
          : input.archived
            ? (existing.archivedAt ?? now)
            : null;
      const nextPinned =
        input.pinned !== undefined
          ? input.pinned
            ? 1
            : 0
          : input.archived === true
            ? 0
            : existing.pinned
              ? 1
              : 0;
      if (nextArchivedAt && nextPinned) {
        throw new PharosStoreError('Unarchive a project before pinning it', 400);
      }
      const nextSectionName =
        input.sectionName !== undefined ? input.sectionName : (existing.sectionName ?? null);
      const nextSortOrder =
        input.sortOrder !== undefined ? input.sortOrder : (existing.sortOrder ?? 0);
      const nextIcon = input.icon !== undefined ? input.icon : (existing.icon ?? null);

      // Pure sidebar/appearance changes do not bump updatedAt so the owner does not see a false unseen badge.
      const touchesContent =
        input.category !== undefined ||
        input.summary !== undefined ||
        input.goal !== undefined ||
        input.status !== undefined ||
        input.parentProjectId !== undefined;
      const nextUpdatedAt = touchesContent ? now : existing.updatedAt;

      this.db
        .prepare(
          `UPDATE projects
           SET name = ?, category = ?, summary = ?, goal = ?, status = ?, accent = ?, icon = ?,
               parent_project_id = ?, pinned = ?, archived_at = ?, sort_order = ?, section_name = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name,
          input.category ?? existing.category,
          input.summary ?? existing.summary,
          input.goal ?? existing.goal,
          input.status ?? existing.status,
          input.accent ?? existing.accent,
          nextIcon,
          nextParentId,
          nextPinned,
          nextArchivedAt,
          nextSortOrder,
          nextSectionName,
          nextUpdatedAt,
          existing.id,
        );
      return this.resolveProject(existing.id);
    });
  }

  deleteProject(idOrSlug: string): { deletedProjectId: string; detachedSubprojectIds: string[] } {
    const result = this.withTransaction(() => {
      const existing = this.resolveProject(idOrSlug);
      const detachedSubprojectIds = (
        this.db
          .prepare('SELECT id FROM projects WHERE parent_project_id = ?')
          .all(existing.id) as Array<{ id: string }>
      ).map((r) => r.id);
      const storageKeys = (
        this.db
          .prepare('SELECT storage_key FROM files WHERE project_id = ? AND storage_key IS NOT NULL')
          .all(existing.id) as Array<{ storage_key: string }>
      ).map((r) => r.storage_key);

      this.db.prepare('DELETE FROM projects WHERE id = ?').run(existing.id);

      const unreferencedKeys = storageKeys.filter((key) => {
        const ref = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM files WHERE storage_key = ?')
          .get(key) as { cnt: number };
        return Number(ref.cnt) === 0;
      });
      return { deletedProjectId: existing.id, detachedSubprojectIds, unreferencedKeys };
    });
    this.documentTextCache.clear();
    this.documentMetaCache.clear();

    for (const key of result.unreferencedKeys) {
      try {
        const target = resolveSafeStoragePath(this.paths.filesDir, key);
        const st = lstatSync(target);
        if (!st.isSymbolicLink() && st.isFile()) {
          unlinkSync(target);
        }
      } catch {
        // Ignore cleanup failure for missing or invalid paths
      }
    }
    return {
      deletedProjectId: result.deletedProjectId,
      detachedSubprojectIds: result.detachedSubprojectIds,
    };
  }

  reorderSidebar(rawInput: ReorderSidebarInput): {
    projects: Project[];
    previous: SidebarReorderEntry[];
  } {
    const input = ReorderSidebarInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const allRows = this.db
        .prepare('SELECT * FROM projects ORDER BY sort_order ASC, rowid ASC')
        .all() as unknown as RawProjectRow[];
      const byId = new Map<string, RawProjectRow>();
      const bySlug = new Map<string, RawProjectRow>();
      for (const r of allRows) {
        byId.set(r.id, r);
        bySlug.set(r.slug, r);
      }

      const seenIds = new Set<string>();
      const resolvedUpdates: Array<{
        row: RawProjectRow;
        entry: SidebarReorderEntry;
        nextParentId: string | null;
        nextSectionName: string | null;
        nextPinned: boolean;
      }> = [];

      for (const entry of input.updates) {
        const row = byId.get(entry.projectId) ?? bySlug.get(entry.projectId);
        if (!row) {
          throw new PharosStoreError(`Project not found: ${entry.projectId}`, 404);
        }
        if (seenIds.has(row.id)) {
          throw new PharosStoreError(`Duplicate project in reorder payload: ${row.id}`, 400);
        }
        seenIds.add(row.id);

        let nextParentId = row.parent_project_id;
        if (entry.parentProjectId !== undefined) {
          if (entry.parentProjectId === null) {
            nextParentId = null;
          } else {
            const parentRow = byId.get(entry.parentProjectId) ?? bySlug.get(entry.parentProjectId);
            if (!parentRow) {
              throw new PharosStoreError(`Parent project not found: ${entry.parentProjectId}`, 404);
            }
            nextParentId = parentRow.id;
          }
        }
        const nextSectionName =
          entry.sectionName !== undefined ? entry.sectionName : row.section_name;
        const nextPinned = entry.pinned !== undefined ? entry.pinned : row.pinned === 1;
        if (row.archived_at && entry.pinned === true) {
          throw new PharosStoreError('Unarchive a project before pinning it', 400);
        }

        resolvedUpdates.push({ row, entry, nextParentId, nextSectionName, nextPinned });
      }

      // Validate post-batch 1-level parent hierarchy cleanly (allows simultaneous promote + nest)
      const nextParentById = new Map<string, string | null>();
      for (const r of allRows) nextParentById.set(r.id, r.parent_project_id);
      for (const u of resolvedUpdates) nextParentById.set(u.row.id, u.nextParentId);

      for (const [id, parentId] of nextParentById) {
        if (!parentId) continue;
        if (parentId === id) {
          throw new PharosStoreError('A project cannot be its own parent', 400);
        }
        if (nextParentById.get(parentId)) {
          const parentName = byId.get(parentId)?.name ?? parentId;
          throw new PharosStoreError(
            `Subprojects cannot be nested deeper than 1 level ("${parentName}" is already a subproject)`,
            400,
          );
        }
      }

      const previous: SidebarReorderEntry[] = resolvedUpdates.map(({ row }) => ({
        projectId: row.id,
        sortOrder: Number(row.sort_order ?? 0),
        sectionName: row.section_name ?? null,
        parentProjectId: row.parent_project_id ?? null,
        pinned: row.pinned === 1,
      }));

      const stmt = this.db.prepare(
        `UPDATE projects
         SET sort_order = ?, section_name = ?, parent_project_id = ?, pinned = ?
         WHERE id = ?`,
      );
      for (const u of resolvedUpdates) {
        stmt.run(
          u.entry.sortOrder,
          u.nextSectionName,
          u.nextParentId,
          u.nextPinned ? 1 : 0,
          u.row.id,
        );
      }

      const projects = (
        this.db
          .prepare('SELECT * FROM projects ORDER BY sort_order ASC, rowid ASC')
          .all() as unknown as RawProjectRow[]
      ).map((r) => this.mapProject(r));

      return { projects, previous };
    });
  }

  renameSection(rawInput: RenameSectionInput): {
    from: string;
    to: string;
    updatedCount: number;
    previous: SidebarReorderEntry[];
  } {
    const input = RenameSectionInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const rows = this.db
        .prepare('SELECT * FROM projects WHERE section_name = ? ORDER BY sort_order ASC, rowid ASC')
        .all(input.from) as unknown as RawProjectRow[];
      const previous: SidebarReorderEntry[] = rows.map((row) => ({
        projectId: row.id,
        sortOrder: Number(row.sort_order ?? 0),
        sectionName: row.section_name ?? null,
        parentProjectId: row.parent_project_id ?? null,
        pinned: row.pinned === 1,
      }));
      if (rows.length > 0) {
        this.db
          .prepare('UPDATE projects SET section_name = ? WHERE section_name = ?')
          .run(input.to, input.from);
      }
      return { from: input.from, to: input.to, updatedCount: rows.length, previous };
    });
  }

  deleteSection(rawName: string): {
    sectionName: string;
    updatedCount: number;
    previous: SidebarReorderEntry[];
  } {
    const sectionName = rawName.trim();
    if (!sectionName) {
      throw new PharosStoreError('Section name cannot be empty', 400);
    }
    return this.withTransaction(() => {
      const rows = this.db
        .prepare('SELECT * FROM projects WHERE section_name = ? ORDER BY sort_order ASC, rowid ASC')
        .all(sectionName) as unknown as RawProjectRow[];
      const previous: SidebarReorderEntry[] = rows.map((row) => ({
        projectId: row.id,
        sortOrder: Number(row.sort_order ?? 0),
        sectionName: row.section_name ?? null,
        parentProjectId: row.parent_project_id ?? null,
        pinned: row.pinned === 1,
      }));
      if (rows.length > 0) {
        this.db
          .prepare('UPDATE projects SET section_name = NULL WHERE section_name = ?')
          .run(sectionName);
      }
      return { sectionName, updatedCount: rows.length, previous };
    });
  }

  updateProjectAppearance(idOrSlug: string, rawInput: UpdateProjectAppearanceInput): Project {
    const input = UpdateProjectAppearanceInputSchema.parse(rawInput);
    const existing = this.resolveProject(idOrSlug);
    const nextIcon = input.icon === undefined ? (existing.icon ?? null) : input.icon;
    const nextAccent = input.accent ?? existing.accent;
    this.db
      .prepare('UPDATE projects SET icon = ?, accent = ? WHERE id = ?')
      .run(nextIcon, nextAccent, existing.id);
    return this.resolveProject(existing.id);
  }

  upsertProjectDeployments(
    idOrSlug: string,
    rawDeployments: readonly UpsertDeploymentEnvironmentInput[],
    options: string | UpsertProjectDeploymentsOptions = 'owner',
  ): UpsertProjectDeploymentsResult {
    const { deployments } = PatchProjectDeploymentsInputSchema.parse({
      deployments: [...rawDeployments],
    });
    const opts: UpsertProjectDeploymentsOptions =
      typeof options === 'string' ? { defaultUpdatedBy: options } : options;
    const defaultUpdatedBy = opts.defaultUpdatedBy ?? 'owner';
    const guards = opts.guards;
    const now = nowIso();
    return this.withTransaction(() => {
      const existing = this.resolveProject(idOrSlug);
      const currentList = existing.deployments ?? [];
      const currentByKey = new Map(currentList.map((e) => [e.key, e]));
      const applicable: UpsertDeploymentEnvironmentInput[] = [];
      const skippedKeys: DeploymentStageKey[] = [];

      for (const u of deployments) {
        const guard = guards?.[u.key];
        if (guard) {
          const cur = currentByKey.get(u.key);
          const curUpdatedAt = cur?.updatedAt ?? null;
          const curHealthUrl = cur?.healthUrl ?? null;
          if (guard.expectedUpdatedAt !== undefined && curUpdatedAt !== guard.expectedUpdatedAt) {
            skippedKeys.push(u.key);
            continue;
          }
          if (guard.expectedHealthUrl !== undefined && curHealthUrl !== guard.expectedHealthUrl) {
            skippedKeys.push(u.key);
            continue;
          }
          if (guard.requireNewerCheckedAt && cur?.checkedAt && typeof u.checkedAt === 'string') {
            const incomingMs = Date.parse(u.checkedAt);
            const curMs = Date.parse(cur.checkedAt);
            const isOlder =
              !Number.isNaN(incomingMs) && !Number.isNaN(curMs)
                ? incomingMs < curMs
                : u.checkedAt < cur.checkedAt;
            if (isOlder) {
              skippedKeys.push(u.key);
              continue;
            }
          }
        }
        applicable.push(u);
      }

      if (applicable.length === 0) {
        return {
          projectId: existing.id,
          deployments: currentList,
          ...(skippedKeys.length > 0 ? { skippedKeys } : {}),
        };
      }

      const merged = this.mergeDeploymentsList(currentList, applicable, now, defaultUpdatedBy);
      this.db
        .prepare('UPDATE projects SET deployments_json = ?, updated_at = ? WHERE id = ?')
        .run(merged.length > 0 ? JSON.stringify(merged) : null, now, existing.id);
      return {
        projectId: existing.id,
        deployments: merged,
        ...(skippedKeys.length > 0 ? { skippedKeys } : {}),
      };
    });
  }

  updateProjectParent(idOrSlug: string, rawInput: UpdateProjectParentInput): Project {
    const input = UpdateProjectParentInputSchema.parse(rawInput);
    const now = nowIso();
    return this.withTransaction(() => {
      const existing = this.resolveProject(idOrSlug);
      const nextParentId = this.resolveValidParentProjectIdInTx(existing.id, input.parentProjectId);
      this.db
        .prepare('UPDATE projects SET parent_project_id = ?, updated_at = ? WHERE id = ?')
        .run(nextParentId, now, existing.id);
      return this.resolveProject(existing.id);
    });
  }

  updateFileLocation(
    fileId: string,
    rawInput: UpdateFileLocationInput,
  ): { file: AttachedFile; projectId: string } {
    const input = UpdateFileLocationInputSchema.parse(rawInput);
    const now = nowIso();
    return this.withTransaction(() => {
      const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as
        RawFileRow | undefined;
      if (!row) throw new PharosStoreError(`File not found: ${fileId}`, 404);

      const nextName = input.name ?? row.name;
      const nextFolder = input.topic ?? input.folder ?? row.folder;
      const nextSummary = input.summary ?? row.summary;
      const nextLocation =
        input.location !== undefined
          ? input.location?.trim() || null
          : row.location?.trim() || null;
      const nextLocationType: FileLocationType | null =
        input.locationType !== undefined
          ? input.locationType
          : input.location !== undefined
            ? nextLocation
              ? inferFileLocationType(nextLocation, Boolean(row.storage_key))
              : row.storage_key
                ? 'attached'
                : null
            : ((row.location_type as FileLocationType | null) ??
              (row.storage_key ? 'attached' : null));

      if (nextLocationType || nextLocation) {
        const locCheck = validateFileLocation(nextLocationType ?? undefined, nextLocation);
        if (!locCheck.ok) {
          throw new PharosStoreError(locCheck.error, 400);
        }
      }

      this.db
        .prepare(
          `UPDATE files
           SET name = ?, folder = ?, summary = ?, location_type = ?, location = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextName, nextFolder, nextSummary, nextLocationType, nextLocation, now, fileId);
      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, row.project_id);

      const saved = this.db
        .prepare('SELECT * FROM files WHERE id = ?')
        .get(fileId) as unknown as RawFileRow;
      return { file: this.mapFile(saved), projectId: row.project_id };
    });
  }

  private pruneDocumentRevisionsTx(docId: string, preserveRevision: number | null): void {
    const revRows = this.db
      .prepare(
        'SELECT revision_number FROM document_revisions WHERE document_id = ? ORDER BY revision_number DESC',
      )
      .all(docId) as Array<{ revision_number: number }>;
    if (revRows.length <= MAX_DOCUMENT_REVISIONS) return;
    const keep = new Set<number>(
      revRows.slice(0, MAX_DOCUMENT_REVISIONS).map((r) => Number(r.revision_number)),
    );
    if (preserveRevision != null && Number.isInteger(preserveRevision) && preserveRevision >= 1) {
      keep.add(preserveRevision);
    }
    const delStmt = this.db.prepare(
      'DELETE FROM document_revisions WHERE document_id = ? AND revision_number = ?',
    );
    for (const row of revRows) {
      const revNum = Number(row.revision_number);
      if (!keep.has(revNum)) {
        delStmt.run(docId, revNum);
      }
    }
  }

  markDocumentViewed(
    docId: string,
    viewedRevision?: number,
  ): {
    documentId: string;
    projectId: string;
    previousLastViewedAt: string | null;
    lastViewedAt: string;
    previousLastViewedRevision: number | null;
    lastViewedRevision: number;
  } {
    if (
      viewedRevision !== undefined &&
      (!Number.isInteger(viewedRevision) || viewedRevision < 1)
    ) {
      throw new PharosStoreError('revisionNumber must be a positive integer', 400);
    }
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          'SELECT id, project_id, last_viewed_at, revision_number, last_viewed_revision, updated_at FROM documents WHERE id = ?',
        )
        .get(docId) as
        | {
            id: string;
            project_id: string;
            last_viewed_at: string | null;
            revision_number: number | null;
            last_viewed_revision: number | null;
            updated_at: string;
          }
        | undefined;
      if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);
      const previousLastViewedAt = row.last_viewed_at ?? null;
      const previousLastViewedRevision =
        row.last_viewed_revision != null ? Number(row.last_viewed_revision) : null;
      const currentRevision = Math.max(1, Number(row.revision_number ?? 1));
      const acknowledged =
        viewedRevision !== undefined ? Math.min(currentRevision, viewedRevision) : currentRevision;
      // Never regress last_viewed_revision if an older tab reports an earlier revision
      const nextLastViewedRevision = Math.max(previousLastViewedRevision ?? 0, acknowledged);
      const now = nowIso();
      let nextLastViewedAt = now;
      if (nextLastViewedRevision < currentRevision) {
        // Keep last_viewed_at monotonic and anchored strictly before the unseen newer revision;
        // revision-aware changed markers keep the report flagged without ever regressing lastViewedAt.
        if (previousLastViewedAt) {
          nextLastViewedAt = previousLastViewedAt;
        } else {
          const ackRevRow = this.db
            .prepare(
              'SELECT created_at FROM document_revisions WHERE document_id = ? AND revision_number = ?',
            )
            .get(docId, nextLastViewedRevision) as { created_at: string } | undefined;
          const candidate = ackRevRow?.created_at ?? now;
          if (candidate >= row.updated_at) {
            const updatedMs = Date.parse(row.updated_at);
            nextLastViewedAt = Number.isFinite(updatedMs)
              ? new Date(Math.max(0, updatedMs - 1)).toISOString()
              : candidate;
          } else {
            nextLastViewedAt = candidate;
          }
        }
      }
      if (previousLastViewedAt && nextLastViewedAt < previousLastViewedAt) {
        nextLastViewedAt = previousLastViewedAt;
      }
      this.db
        .prepare(
          'UPDATE documents SET last_viewed_at = ?, last_viewed_revision = ? WHERE id = ?',
        )
        .run(nextLastViewedAt, nextLastViewedRevision, docId);
      // Prune against the actual acknowledged revision so an unseen newer baseline is never dropped
      this.pruneDocumentRevisionsTx(docId, nextLastViewedRevision);
      return {
        documentId: docId,
        projectId: row.project_id,
        previousLastViewedAt,
        lastViewedAt: nextLastViewedAt,
        previousLastViewedRevision,
        lastViewedRevision: nextLastViewedRevision,
      };
    });
  }

  /**
   * Owner "Mark unread": clears both read-state columns so the report counts as never opened
   * again (Library, Map and Inbox "New reports" show the blue unread mark). Revisions are kept.
   */
  markDocumentUnread(docId: string): MarkDocumentUnreadResult {
    return this.withTransaction(() => {
      const row = this.db
        .prepare('SELECT id, project_id, last_viewed_at, last_viewed_revision FROM documents WHERE id = ?')
        .get(docId) as
        | {
            id: string;
            project_id: string;
            last_viewed_at: string | null;
            last_viewed_revision: number | null;
          }
        | undefined;
      if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);
      this.db
        .prepare('UPDATE documents SET last_viewed_at = NULL, last_viewed_revision = NULL WHERE id = ?')
        .run(docId);
      return {
        documentId: docId,
        projectId: row.project_id,
        previousLastViewedAt: row.last_viewed_at ?? null,
        previousLastViewedRevision:
          row.last_viewed_revision != null ? Number(row.last_viewed_revision) : null,
        lastViewedAt: null,
        lastViewedRevision: null,
      };
    });
  }

  private upsertFieldValuesTx(
    docId: string,
    values: DocumentFieldValuesInput,
    updatedBy: string,
    now: string,
  ): void {
    const entries = Object.entries(values);
    if (entries.length === 0) return;

    const existingKeys = new Set(
      (
        this.db
          .prepare('SELECT key FROM document_field_values WHERE document_id = ?')
          .all(docId) as Array<{ key: string }>
      ).map((r) => r.key),
    );
    let totalKeys = existingKeys.size;
    for (const [key] of entries) {
      if (!existingKeys.has(key)) totalKeys += 1;
    }
    if (totalKeys > MAX_DOCUMENT_FIELD_KEYS) {
      throw new PharosStoreError(
        `Report cannot store more than ${MAX_DOCUMENT_FIELD_KEYS} field values`,
        400,
      );
    }

    const stmt = this.db.prepare(`
      INSERT INTO document_field_values (document_id, key, value_json, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(document_id, key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `);
    for (const [key, value] of entries) {
      stmt.run(docId, key, JSON.stringify(value), now, updatedBy);
    }
  }

  updateDocumentFields(
    docId: string,
    rawInput: UpdateDocumentFieldsInput,
    updatedBy = 'owner',
  ): {
    documentId: string;
    projectId: string;
    fieldValues: DocumentFieldValuesMap;
    updatedAt: string;
  } {
    const input = UpdateDocumentFieldsInputSchema.parse(rawInput);

    return this.withTransaction(() => {
      const row = this.db
        .prepare('SELECT id, project_id, updated_at FROM documents WHERE id = ?')
        .get(docId) as { id: string; project_id: string; updated_at: string } | undefined;
      if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);

      const keys = Object.keys(input.values);
      const now = nowIso();
      if (keys.length > 0) {
        this.upsertFieldValuesTx(docId, input.values, updatedBy, now);
        this.db.prepare('UPDATE documents SET updated_at = ? WHERE id = ?').run(now, docId);
        this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, row.project_id);
      }

      return {
        documentId: docId,
        projectId: row.project_id,
        fieldValues: this.getDocumentFieldValuesMap(docId) ?? {},
        updatedAt: keys.length > 0 ? now : row.updated_at,
      };
    });
  }

  togglePinDocument(docId: string, pinned?: boolean): PharosDocument {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as
      RawDocumentRow | undefined;
    if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);

    const nextPinned = typeof pinned === 'boolean' ? (pinned ? 1 : 0) : row.pinned === 1 ? 0 : 1;
    this.db.prepare('UPDATE documents SET pinned = ? WHERE id = ?').run(nextPinned, docId);
    const updated = this.db
      .prepare('SELECT * FROM documents WHERE id = ?')
      .get(docId) as unknown as RawDocumentRow;
    return this.mapDocument(updated, this.getDocumentFieldValuesMap(docId));
  }

  // ── Sandboxed HTML Report & Stored File Retrieval ──────────────────────────

  getDocument(docId: string): PharosDocument {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as
      RawDocumentRow | undefined;
    if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);
    const htmlHash = hashReportHtml(row.html);
    const sectionTitles = extractReportSectionTitles(row.html);
    const boardBlock = extractBoardBlockFromHtml(row.html);
    const hasBoard = row.kind === 'board' || boardBlock !== null;
    return this.mapDocument(row, this.getDocumentFieldValuesMap(docId), {
      htmlHash,
      sectionTitles,
      ...(hasBoard ? { hasBoard: true } : {}),
      ...(boardBlock ? { boardJson: boardBlock } : {}),
    });
  }

  getDocumentHtml(docId: string): { title: string; html: string; projectId: string } {
    const row = this.db
      .prepare('SELECT project_id, title, html FROM documents WHERE id = ?')
      .get(docId) as { project_id: string; title: string; html: string } | undefined;
    if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);
    return {
      projectId: row.project_id,
      title: row.title,
      html: normalizeVisualReportHtml(row.html, row.title),
    };
  }

  listDocumentRevisions(docId: string): DocumentRevisionsResponse {
    return this.withReadTransaction(() => {
      const doc = this.db
        .prepare(
          `SELECT id, kind, title, summary, takeaway, html, revision_number, last_viewed_revision,
                  last_content_updated_at, updated_at
           FROM documents WHERE id = ?`,
        )
        .get(docId) as
        | {
            id: string;
            kind: string;
            title: string;
            summary: string;
            takeaway: string;
            html: string;
            revision_number: number | null;
            last_viewed_revision: number | null;
            last_content_updated_at: string | null;
            updated_at: string;
          }
        | undefined;
      if (!doc) throw new PharosStoreError(`Document not found: ${docId}`, 404);

      const currentRevision = Math.max(1, Number(doc.revision_number ?? 1));
      const lastViewedRevision =
        doc.last_viewed_revision != null && Number(doc.last_viewed_revision) >= 1
          ? Number(doc.last_viewed_revision)
          : null;
      const hasHistoricalBoard = Boolean(
        (
          this.db
            .prepare(
              "SELECT 1 AS hit FROM document_revisions WHERE document_id = ? AND html LIKE '%pharos-board%' LIMIT 1",
            )
            .get(docId) as { hit: number } | undefined
        )?.hit,
      );
      const includeBoard =
        doc.kind === 'board' ||
        hasHistoricalBoard ||
        extractBoardBlockFromHtml(doc.html) !== null;

      const revRows = this.db
        .prepare(
          includeBoard
            ? `SELECT revision_number, title, summary, takeaway, html, html_hash, created_at
               FROM document_revisions
               WHERE document_id = ?
               ORDER BY revision_number DESC`
            : `SELECT revision_number, title, summary, takeaway, html_hash, created_at
               FROM document_revisions
               WHERE document_id = ?
               ORDER BY revision_number DESC`,
        )
        .all(docId) as Array<{
        revision_number: number;
        title: string;
        summary: string;
        takeaway: string;
        html?: string;
        html_hash: string;
        created_at: string;
      }>;

      const revisions: DocumentRevisionSummary[] =
        revRows.length > 0
          ? revRows.map((r) => {
              const boardJson =
                includeBoard && typeof r.html === 'string'
                  ? (extractBoardBlockFromHtml(r.html) ?? undefined)
                  : undefined;
              return {
                revisionNumber: Number(r.revision_number),
                title: r.title,
                summary: r.summary,
                takeaway: r.takeaway,
                htmlHash: r.html_hash,
                createdAt: r.created_at,
                ...(Number(r.revision_number) === currentRevision ? { isCurrent: true } : {}),
                ...(boardJson !== undefined ? { boardJson } : {}),
              };
            })
          : [
              {
                revisionNumber: currentRevision,
                title: doc.title,
                summary: doc.summary,
                takeaway: doc.takeaway,
                htmlHash: hashReportHtml(doc.html),
                createdAt: doc.last_content_updated_at ?? doc.updated_at,
                isCurrent: true,
                ...(includeBoard
                  ? (() => {
                      const b = extractBoardBlockFromHtml(doc.html);
                      return b ? { boardJson: b } : {};
                    })()
                  : {}),
              },
            ];

      return {
        documentId: docId,
        currentRevision,
        lastViewedRevision,
        revisions,
      };
    });
  }

  getDocumentRevisionHtml(docId: string, revisionNumber: number): DocumentRevisionHtmlResult {
    if (!Number.isInteger(revisionNumber) || revisionNumber < 1) {
      throw new PharosStoreError('Revision number must be a positive integer', 400);
    }
    return this.withReadTransaction(() => {
      const doc = this.db
        .prepare(
          'SELECT id, project_id, title, html, revision_number, last_content_updated_at, updated_at FROM documents WHERE id = ?',
        )
        .get(docId) as
        | {
            id: string;
            project_id: string;
            title: string;
            html: string;
            revision_number: number | null;
            last_content_updated_at: string | null;
            updated_at: string;
          }
        | undefined;
      if (!doc) throw new PharosStoreError(`Document not found: ${docId}`, 404);

      const rev = this.db
        .prepare(
          `SELECT revision_number, title, html, created_at
           FROM document_revisions
           WHERE document_id = ? AND revision_number = ?`,
        )
        .get(docId, revisionNumber) as
        | { revision_number: number; title: string; html: string; created_at: string }
        | undefined;
      if (rev) {
        return {
          documentId: docId,
          projectId: doc.project_id,
          revisionNumber: Number(rev.revision_number),
          title: rev.title,
          html: normalizeVisualReportHtml(rev.html, rev.title),
          createdAt: rev.created_at,
        };
      }

      const currentRevision = Math.max(1, Number(doc.revision_number ?? 1));
      if (revisionNumber === currentRevision) {
        return {
          documentId: docId,
          projectId: doc.project_id,
          revisionNumber: currentRevision,
          title: doc.title,
          html: normalizeVisualReportHtml(doc.html, doc.title),
          createdAt: doc.last_content_updated_at ?? doc.updated_at,
        };
      }

      throw new PharosStoreError(`Revision v${revisionNumber} not found for document: ${docId}`, 404);
    });
  }

  getDocumentRevisionDiff(
    docId: string,
    opts?: GetDocumentRevisionDiffOptions,
  ): DocumentDiffResponse {
    const snapshots = this.withReadTransaction(() => {
      const doc = this.db
        .prepare(
          `SELECT id, title, takeaway, html, revision_number, last_viewed_revision,
                  last_content_updated_at, updated_at
           FROM documents WHERE id = ?`,
        )
        .get(docId) as
        | {
            id: string;
            title: string;
            takeaway: string;
            html: string;
            revision_number: number | null;
            last_viewed_revision: number | null;
            last_content_updated_at: string | null;
            updated_at: string;
          }
        | undefined;
      if (!doc) throw new PharosStoreError(`Document not found: ${docId}`, 404);

      const currentRevision = Math.max(1, Number(doc.revision_number ?? 1));
      const lastViewedRevision =
        doc.last_viewed_revision != null && Number(doc.last_viewed_revision) >= 1
          ? Number(doc.last_viewed_revision)
          : null;

      const toRevision = opts?.toRevision ?? currentRevision;
      if (!Number.isInteger(toRevision) || toRevision < 1) {
        throw new PharosStoreError('to revision must be a positive integer', 400);
      }

      const availableRevNums = (
        this.db
          .prepare(
            'SELECT revision_number FROM document_revisions WHERE document_id = ? ORDER BY revision_number DESC',
          )
          .all(docId) as Array<{ revision_number: number }>
      ).map((r) => Number(r.revision_number));
      if (!availableRevNums.includes(currentRevision)) {
        availableRevNums.unshift(currentRevision);
      }

      let fromRevision: number;
      if (opts?.fromRevision !== undefined) {
        if (!Number.isInteger(opts.fromRevision) || opts.fromRevision < 1) {
          throw new PharosStoreError('from revision must be a positive integer', 400);
        }
        if (
          opts.allowFallback &&
          opts.fromRevision < toRevision &&
          !availableRevNums.includes(opts.fromRevision)
        ) {
          const priorAvailable = availableRevNums.filter((n) => n < toRevision);
          fromRevision = priorAvailable[priorAvailable.length - 1] ?? toRevision;
        } else {
          fromRevision = opts.fromRevision;
        }
      } else if (lastViewedRevision != null && lastViewedRevision < toRevision) {
        if (availableRevNums.includes(lastViewedRevision)) {
          fromRevision = lastViewedRevision;
        } else {
          // If the last-viewed baseline was pruned, fall back to the oldest retained snapshot
          // strictly before `toRevision` so automatic diffs never 404.
          const priorAvailable = availableRevNums.filter((n) => n < toRevision);
          fromRevision = priorAvailable[priorAvailable.length - 1] ?? toRevision;
        }
      } else {
        const prior = availableRevNums.find((n) => n < toRevision);
        fromRevision = prior ?? toRevision;
      }

      if (fromRevision > toRevision) {
        throw new PharosStoreError('from revision must be less than or equal to to revision', 400);
      }

      const loadSnapshot = (revNum: number) => {
        const revRow = this.db
          .prepare(
            `SELECT revision_number, title, takeaway, html, created_at
             FROM document_revisions
             WHERE document_id = ? AND revision_number = ?`,
          )
          .get(docId, revNum) as RawDocumentRevisionRow | undefined;
        if (revRow) {
          return {
            revisionNumber: Number(revRow.revision_number),
            title: revRow.title,
            takeaway: revRow.takeaway,
            html: revRow.html,
            createdAt: revRow.created_at,
          };
        }
        if (revNum === currentRevision) {
          return {
            revisionNumber: currentRevision,
            title: doc.title,
            takeaway: doc.takeaway,
            html: doc.html,
            createdAt: doc.last_content_updated_at ?? doc.updated_at,
          };
        }
        throw new PharosStoreError(`Revision v${revNum} not found for document: ${docId}`, 404);
      };

      const toSnap = loadSnapshot(toRevision);
      const fromSnap = fromRevision === toRevision ? null : loadSnapshot(fromRevision);
      return { currentRevision, lastViewedRevision, fromRevision, toRevision, fromSnap, toSnap };
    });

    if (!snapshots.fromSnap) {
      return {
        documentId: docId,
        currentRevision: snapshots.currentRevision,
        lastViewedRevision: snapshots.lastViewedRevision,
        diff: {
          fromRevision: snapshots.fromRevision,
          toRevision: snapshots.toRevision,
          fromUpdatedAt: snapshots.toSnap.createdAt,
          toUpdatedAt: snapshots.toSnap.createdAt,
          hasChanges: false,
          titleChanged: false,
          takeawayChanged: false,
          boardChanged: false,
          introChanged: false,
          introChangedBlockCount: 0,
          introRemovedBlockCount: 0,
          introChangedBlockFingerprints: [],
          introChangedFigureIndices: [],
          introChangedSvgIndices: [],
          addedSections: 0,
          modifiedSections: 0,
          removedSections: [],
          sections: [],
        },
      };
    }

    const diff = computeReportRevisionDiff(snapshots.fromSnap.html, snapshots.toSnap.html, {
      fromRevision: snapshots.fromSnap.revisionNumber,
      toRevision: snapshots.toSnap.revisionNumber,
      fromUpdatedAt: snapshots.fromSnap.createdAt,
      toUpdatedAt: snapshots.toSnap.createdAt,
      previousTitle: snapshots.fromSnap.title,
      currentTitle: snapshots.toSnap.title,
      previousTakeaway: snapshots.fromSnap.takeaway,
      currentTakeaway: snapshots.toSnap.takeaway,
    });

    return {
      documentId: docId,
      currentRevision: snapshots.currentRevision,
      lastViewedRevision: snapshots.lastViewedRevision,
      diff,
    };
  }

  getStoredFileDescriptor(fileId: string): StoredFileDescriptor {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as
      RawFileRow | undefined;
    if (!row) throw new PharosStoreError(`File not found: ${fileId}`, 404);
    if (!row.storage_key) {
      throw new PharosStoreError(`File "${row.name}" is metadata-only and has no local bytes`, 404);
    }

    let absPath: string;
    try {
      absPath = resolveSafeStoragePath(this.paths.filesDir, row.storage_key);
    } catch (err) {
      throw new PharosStoreError(
        err instanceof Error ? err.message : 'Invalid stored file path',
        403,
      );
    }
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(absPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        throw new PharosStoreError(`Stored file missing on disk for "${row.name}"`, 404);
      }
      throw err;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new PharosStoreError(
        `Refusing to serve non-regular or symlinked file for "${row.name}"`,
        403,
      );
    }
    return {
      file: this.mapFile(row),
      mimeType: inferMimeType(row.name, row.mime_type ?? undefined),
      ...(row.mime_type ? { rawMimeType: row.mime_type } : {}),
      sizeBytes: st.size,
      absPath,
    };
  }

  getStoredFileContent(fileId: string): StoredFileContent {
    const desc = this.getStoredFileDescriptor(fileId);
    let fd: number | null = null;
    try {
      try {
        fd = openRegularFileReadOnlyNoFollow(desc.absPath!, this.paths.filesDir).fd;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'ENOENT') {
          throw new PharosStoreError(`Stored file missing on disk for "${desc.file.name}"`, 404);
        }
        if (code === 'ELOOP' || code === 'ENOTREG') {
          throw new PharosStoreError(
            `Refusing to serve non-regular or symlinked file for "${desc.file.name}"`,
            403,
          );
        }
        throw err;
      }
      return {
        file: desc.file,
        mimeType: desc.mimeType,
        ...(desc.rawMimeType ? { rawMimeType: desc.rawMimeType } : {}),
        buffer: readFileSync(fd),
      };
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
    }
  }

  async writeStoredFileContent(
    fileId: string,
    stream: Readable,
    opts?: { mimeType?: string; maxBytes?: number },
  ): Promise<{ file: AttachedFile; projectId: string }> {
    const { row, expectedGeneration } = this.withTransaction(() => {
      const existing = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as
        RawFileRow | undefined;
      if (!existing) throw new PharosStoreError(`File not found: ${fileId}`, 404);
      let gen = existing.generation;
      if (!gen) {
        gen = randomBytes(12).toString('hex');
        this.db.prepare('UPDATE files SET generation = ? WHERE id = ?').run(gen, fileId);
      }
      return { row: existing, expectedGeneration: gen };
    });

    const maxBytes = opts?.maxBytes ?? MAX_STREAM_UPLOAD_BYTES;
    const safeName = sanitizeSegment(row.name, 'attachment');
    const storageKey =
      row.storage_key ??
      join(sanitizeSegment(row.project_id, 'project'), `${sanitizeSegment(fileId)}-${safeName}`);
    const destAbs = ensureSafeStorageParentDir(this.paths.filesDir, storageKey);
    const tmpPath = `${destAbs}.tmp-${randomBytes(8).toString('hex')}`;

    const cleanupTmp = () => {
      try {
        if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
      } catch {
        // Ignore temp cleanup failure
      }
    };

    let bytesWritten = 0;
    try {
      await new Promise<void>((resolveWrite, rejectWrite) => {
        const ws = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 });
        let settled = false;
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          stream.unpipe(ws);
          ws.destroy();
          rejectWrite(err);
        };
        ws.on('error', fail);
        stream.on('error', fail);
        stream.on('aborted', () => fail(new PharosStoreError('Upload stream aborted', 499)));
        stream.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          bytesWritten += buf.byteLength;
          if (bytesWritten > maxBytes) {
            fail(
              new PharosStoreError(`File exceeds ${formatBytes(maxBytes)} upload limit`, 413),
            );
          }
        });
        ws.on('finish', () => {
          if (!settled) {
            settled = true;
            resolveWrite();
          }
        });
        stream.pipe(ws);
      });

      if (bytesWritten === 0) {
        cleanupTmp();
        throw new PharosStoreError('Upload body is empty', 400);
      }

      // Atomically revalidate the file row AND its original attachment generation, update
      // metadata, and move bytes into place inside a single synchronous transaction so
      // concurrent deleteFile() or delete+re-attach under the same ID cannot be overwritten.
      return this.withTransaction(() => {
        const currentRow = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as
          RawFileRow | undefined;
        if (!currentRow || currentRow.generation !== expectedGeneration) {
          throw new PharosStoreError(`File not found: ${fileId}`, 404);
        }

        const finalStorageKey = currentRow.storage_key ?? storageKey;
        const verifiedDest = ensureSafeStorageParentDir(this.paths.filesDir, finalStorageKey);

        const rawMime = sanitizeExplicitMimeType(opts?.mimeType?.split(';')[0]);
        const storedMime =
          rawMime && rawMime !== 'application/octet-stream'
            ? rawMime
            : (currentRow.mime_type ?? inferMimeType(currentRow.name));
        const resolvedMime = inferMimeType(currentRow.name, storedMime);
        let nextFileType = currentRow.file_type as FileType;
        if (nextFileType === 'document') {
          if (resolvedMime.startsWith('video/')) nextFileType = 'video';
          else if (resolvedMime.startsWith('audio/')) nextFileType = 'audio';
          else if (resolvedMime.startsWith('image/')) nextFileType = 'image';
          else if (resolvedMime === 'application/pdf') nextFileType = 'pdf';
        }

        const now = nowIso();
        const nextGeneration = randomBytes(12).toString('hex');
        const updateRes = this.db
          .prepare(
            `UPDATE files
             SET storage_key = ?, size_bytes = ?, size_label = ?, mime_type = ?, file_type = ?, updated_at = ?, generation = ?
             WHERE id = ? AND generation = ?`,
          )
          .run(
            finalStorageKey,
            bytesWritten,
            formatBytes(bytesWritten),
            storedMime,
            nextFileType,
            now,
            nextGeneration,
            fileId,
            expectedGeneration,
          );
        if (Number(updateRes.changes) !== 1) {
          throw new PharosStoreError(`File not found: ${fileId}`, 404);
        }

        renameSync(tmpPath, verifiedDest);
        const updated = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as unknown as RawFileRow;
        return { file: this.mapFile(updated), projectId: currentRow.project_id };
      });
    } catch (err) {
      cleanupTmp();
      throw err;
    }
  }

  // ── Owner edits and deletion of reports and tasks (HTTP only) ──

  /** Owner edits keep the date and revision, so they do not show a new "changed" mark. */
  renameDocument(docId: string, rawInput: UpdateDocumentMetadataInput) {
    const input = UpdateDocumentMetadataInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT project_id, title, revision_number, parent_document_id, sort_order, superseded_by
           FROM documents WHERE id = ?`,
        )
        .get(docId) as
        | (DocumentWikiRow & Pick<RawDocumentRow, 'project_id' | 'title' | 'revision_number'>)
        | undefined;
      if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);
      this.validateDocumentLinksInTx(row.project_id, docId, input, {
        existingParentDocumentId: row.parent_document_id,
      });
      const wiki = mergeDocumentWikiFields(input, row);
      const title = input.title ?? row.title;
      this.db
        .prepare(
          `UPDATE documents SET title = ?, parent_document_id = ?, sort_order = ?, superseded_by = ?
           WHERE id = ?`,
        )
        .run(title, wiki.parentDocumentId, wiki.sortOrder, wiki.supersededBy, docId);
      if (input.title !== undefined) {
        // Keep the current revision snapshot in sync for subsequent diffs.
        this.db
          .prepare(
            'UPDATE document_revisions SET title = ? WHERE document_id = ? AND revision_number = ?',
          )
          .run(title, docId, Math.max(1, Number(row.revision_number ?? 1)));
      }
      return { id: docId, projectId: row.project_id, title, ...wiki };
    });
  }

  /**
   * Deletes a report for good. Its comments and form answers go with it (cascade); decisions and
   * requests that named it keep their own rows with the link cleared; tasks stop listing it.
   * ON DELETE SET NULL promotes children and clears supersededBy in this same transaction.
   */
  deleteDocument(docId: string): { deletedDocumentId: string; projectId: string } {
    const deleted = this.withTransaction(() => {
      const row = this.db.prepare('SELECT id, project_id FROM documents WHERE id = ?').get(docId) as
        { id: string; project_id: string } | undefined;
      if (!row) throw new PharosStoreError(`Document not found: ${docId}`, 404);
      this.dropIdFromItemListsInTx('related_docs_json', row.id);
      this.db.prepare('DELETE FROM documents WHERE id = ?').run(row.id);
      return { deletedDocumentId: row.id, projectId: row.project_id };
    });
    this.documentTextCache.delete(deleted.deletedDocumentId);
    this.documentMetaCache.delete(deleted.deletedDocumentId);
    return deleted;
  }

  /** Renames a task. The date stays, as for a report. */
  renameItem(itemId: string, rawInput: RenameTitleInput): { id: string; projectId: string; title: string } {
    const input = RenameTitleInputSchema.parse(rawInput);
    const row = this.db.prepare('SELECT id, project_id FROM items WHERE id = ?').get(itemId) as
      { id: string; project_id: string } | undefined;
    if (!row) throw new PharosStoreError(`Item not found: ${itemId}`, 404);
    this.db.prepare('UPDATE items SET title = ? WHERE id = ?').run(input.title, itemId);
    return { id: row.id, projectId: row.project_id, title: input.title };
  }

  /** Owner force-release for stale/abandoned agent claims (HTTP-only, never MCP). */
  forceReleaseItemClaim(
    itemId: string,
    opts?: ForceReleaseClaimOptions,
  ): ForceReleaseClaimResult {
    const reopenIfInProgress = opts?.reopenIfInProgress !== false;
    const now = nowIso();
    return this.withTransaction(() => {
      const row = this.db
        .prepare('SELECT id, project_id, claimed_by, claimed_at, status FROM items WHERE id = ?')
        .get(itemId) as
        | {
            id: string;
            project_id: string;
            claimed_by: string | null;
            claimed_at: string | null;
            status: Item['status'];
          }
        | undefined;
      if (!row) throw new PharosStoreError(`Item not found: ${itemId}`, 404);

      if (!row.claimed_by) {
        return {
          id: row.id,
          projectId: row.project_id,
          previousClaimedBy: null,
          previousClaimedAt: null,
          status: row.status,
          released: false,
        };
      }

      if (
        (opts?.expectedClaimedBy !== undefined && row.claimed_by !== opts.expectedClaimedBy) ||
        (opts?.expectedClaimedAt !== undefined && (row.claimed_at ?? '') !== opts.expectedClaimedAt)
      ) {
        throw new PharosStoreError(
          `Claim changed: item "${row.id}" is now held by ${row.claimed_by} since ${row.claimed_at ?? 'unknown time'}`,
          409,
          'CLAIM_CONFLICT',
        );
      }

      const nextStatus: Item['status'] =
        reopenIfInProgress && row.status === 'in_progress' ? 'open' : row.status;
      this.db
        .prepare(
          'UPDATE items SET claimed_by = NULL, claimed_at = NULL, status = ?, updated_at = ? WHERE id = ?',
        )
        .run(nextStatus, now, row.id);
      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, row.project_id);

      return {
        id: row.id,
        projectId: row.project_id,
        previousClaimedBy: row.claimed_by,
        previousClaimedAt: row.claimed_at,
        status: nextStatus,
        released: true,
      };
    });
  }

  /** Owner review confirmation, revocation, or reviewPolicy switch (HTTP-only, never MCP). */
  reviewItem(itemId: string, rawInput: ReviewItemInput): ReviewItemResult {
    const input = ReviewItemInputSchema.parse(rawInput);
    const now = nowIso();
    return this.withTransaction(() => {
      const row = this.db.prepare('SELECT * FROM items WHERE id = ?').get(itemId) as
        | unknown
        | undefined as RawItemRow | undefined;
      if (!row) throw new PharosStoreError(`Item not found: ${itemId}`, 404);

      const reviewers = parseReviewers(row.reviewers_json, row.reviewer);
      const prevPolicy = parseReviewPolicy(row.review_policy);
      const specVersion = normalizeSpecVersion(row.review_spec_version);
      const confirmationMeta = parseReviewConfirmationMeta(row.review_confirmations_json);
      let confirmations = parseReviewConfirmations(row.review_confirmations_json, reviewers).filter(
        (c) =>
          confirmationSpecVersion(confirmationMeta.get(c.reviewer.trim().toLowerCase())) >=
          specVersion,
      );

      if (input.reviewPolicy !== undefined && reviewers.length === 0) {
        throw new PharosStoreError(
          `Cannot set review policy on task "${row.title}" because it has no listed reviewers.`,
          400,
        );
      }

      if (input.action === 'confirm') {
        const ownerEntry = reviewers.find((r) => r.trim().toLowerCase() === 'owner');
        if (!ownerEntry) {
          throw reviewGateBlocked(
            `Only listed reviewers can confirm review; "owner" is not listed in reviewers for task "${row.title}".`,
          );
        }
        if (
          row.assignee?.trim().toLowerCase() === 'owner' ||
          row.claimed_by?.trim().toLowerCase() === 'owner'
        ) {
          throw reviewGateBlocked(
            `Assignee or active worker cannot confirm their own review on task "${row.title}".`,
          );
        }
        confirmationMeta.set('owner', { specVersion });
        confirmations = [
          ...confirmations.filter((c) => c.reviewer.trim().toLowerCase() !== 'owner'),
          {
            reviewer: ownerEntry,
            confirmedAt: now,
            ...(input.note ? { note: input.note } : {}),
          },
        ];
      } else if (input.action === 'revoke') {
        const ownerEntry = reviewers.find((r) => r.trim().toLowerCase() === 'owner');
        if (!ownerEntry) {
          throw reviewGateBlocked(
            `Only listed reviewers can withdraw review confirmation; "owner" is not listed in reviewers for task "${row.title}".`,
          );
        }
        if (row.status === 'done') {
          throw reviewGateBlocked(
            `Cannot withdraw review confirmation on done task "${row.title}"; reopen the task first.`,
          );
        }
        const hadOwnerConf = confirmations.some((c) => c.reviewer.trim().toLowerCase() === 'owner');
        if (!hadOwnerConf) {
          throw reviewGateBlocked(
            `No recorded owner review confirmation to withdraw on task "${row.title}".`,
          );
        }
        confirmations = confirmations.filter((c) => c.reviewer.trim().toLowerCase() !== 'owner');
      }

      const nextPolicy = input.reviewPolicy ?? prevPolicy;
      const gate = evaluateItemReviewGate({
        reviewers,
        reviewPolicy: nextPolicy,
        reviewConfirmations: confirmations,
      });

      if (row.status === 'done' && input.reviewPolicy === 'all' && !gate.satisfied) {
        throw reviewGateBlocked(
          `Cannot require all reviewers on already-done task "${row.title}" while ${gate.pendingReviewers.join(', ')} have not confirmed; reopen it first.`,
        );
      }

      if (input.markDone && !gate.satisfied) {
        throw reviewGateBlocked(
          `Cannot mark task "${row.title}" done yet: still waiting on ${gate.pendingReviewers.join(', ')}.`,
        );
      }

      const nextStatus: Item['status'] =
        input.markDone && row.status !== 'done' ? 'done' : (row.status as Item['status']);
      const nextClaimedBy = nextStatus === 'done' ? null : row.claimed_by;
      const nextClaimedAt = nextStatus === 'done' ? null : row.claimed_at;
      const nextDoneAt = nextStatus === 'done' ? (row.done_at ?? now) : row.done_at;

      this.db
        .prepare(
          `UPDATE items
           SET review_policy = ?,
               review_confirmations_json = ?,
               status = ?,
               claimed_by = ?,
               claimed_at = ?,
               done_at = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          reviewers.length > 0 ? (nextPolicy ?? null) : null,
          serializeReviewConfirmations(gate.confirmations, confirmationMeta),
          nextStatus,
          nextClaimedBy,
          nextClaimedAt,
          nextDoneAt,
          now,
          row.id,
        );
      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, row.project_id);

      const updatedRow = this.db
        .prepare('SELECT * FROM items WHERE id = ?')
        .get(row.id) as unknown as RawItemRow;
      const commentRows = this.db
        .prepare('SELECT * FROM item_comments WHERE item_id = ? ORDER BY created_at ASC')
        .all(row.id) as unknown as RawItemCommentRow[];
      const mapped = this.mapItem(
        updatedRow,
        commentRows.map((c) => this.mapItemComment(c)),
      );
      return { item: mapped, projectId: row.project_id, reviewGate: gate };
    });
  }

  /** Deletes a task for good. Its comments go with it; other tasks stop depending on it. */
  deleteItem(itemId: string): { deletedItemId: string; projectId: string } {
    return this.withTransaction(() => {
      const row = this.db.prepare('SELECT id, project_id FROM items WHERE id = ?').get(itemId) as
        { id: string; project_id: string } | undefined;
      if (!row) throw new PharosStoreError(`Item not found: ${itemId}`, 404);
      this.dropIdFromItemListsInTx('depends_on_json', row.id);
      this.db.prepare('DELETE FROM items WHERE id = ?').run(row.id);
      return { deletedItemId: row.id, projectId: row.project_id };
    });
  }

  /**
   * Deletes an attached file for good (owner HTTP control, never MCP).
   * Removes dangling file ID references from items, documents, decisions, and requests,
   * and unlinks unreferenced stored bytes safely under `<PHAROS_HOME>/files/` after commit.
   */
  deleteFile(fileId: string): DeleteFileResult {
    const result = this.withTransaction(() => {
      const row = this.db
        .prepare('SELECT id, project_id, storage_key FROM files WHERE id = ?')
        .get(fileId) as { id: string; project_id: string; storage_key: string | null } | undefined;
      if (!row) throw new PharosStoreError(`File not found: ${fileId}`, 404);

      this.dropIdFromJsonListInTx('items', 'evidence_json', row.id);
      this.dropIdFromJsonListInTx('documents', 'sources_json', row.id);
      this.dropIdFromJsonListInTx('decisions', 'sources_json', row.id);
      this.dropIdFromJsonListInTx('requests', 'reference_files_json', row.id);
      this.db.prepare('DELETE FROM files WHERE id = ?').run(row.id);

      let unreferencedKey: string | null = null;
      if (row.storage_key) {
        const ref = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM files WHERE storage_key = ?')
          .get(row.storage_key) as { cnt: number };
        if (Number(ref.cnt) === 0) {
          unreferencedKey = row.storage_key;
        }
      }
      return { deletedFileId: row.id, projectId: row.project_id, unreferencedKey };
    });

    if (result.unreferencedKey) {
      try {
        const target = resolveSafeStoragePath(this.paths.filesDir, result.unreferencedKey);
        const st = lstatSync(target);
        if (!st.isSymbolicLink() && st.isFile()) {
          unlinkSync(target);
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'ENOENT') {
          console.warn(
            `[pharos] failed to unlink deleted file storage key "${result.unreferencedKey}": ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    return { deletedFileId: result.deletedFileId, projectId: result.projectId };
  }

  /** Archives a report or a task, or brings it back. The date stays, as for a rename. */
  setArchived(
    kind: 'document' | 'item',
    id: string,
    rawInput: SetArchivedInput,
  ): { id: string; projectId: string; archivedAt: string | null } {
    const input = SetArchivedInputSchema.parse(rawInput);
    const table = kind === 'document' ? 'documents' : 'items';
    const row = this.db.prepare(`SELECT id, project_id, archived_at FROM ${table} WHERE id = ?`).get(id) as
      { id: string; project_id: string; archived_at: string | null } | undefined;
    if (!row) throw new PharosStoreError(`${kind === 'document' ? 'Document' : 'Item'} not found: ${id}`, 404);
    const next = input.archived ? (row.archived_at ?? nowIso()) : null;
    this.withTransaction(() => {
      this.db.prepare(`UPDATE ${table} SET archived_at = ? WHERE id = ?`).run(next, id);
      if (kind === 'document') this.clearOpenTidySuggestionInTx('document_id', id);
    });
    return { id: row.id, projectId: row.project_id, archivedAt: next };
  }

  /**
   * Renames a topic within one project: every report and source in it moves to the new name.
   * A name another topic of the project already has is refused, so Undo can always split them back.
   */
  renameTopic(
    idOrSlug: string,
    rawInput: RenameTopicInput,
  ): { projectId: string; from: string; to: string; documents: number; files: number } {
    const input = RenameTopicInputSchema.parse(rawInput);
    return this.withTransaction(() => {
      const project = this.resolveProject(idOrSlug);
      const count = (table: string, folder: string) =>
        Number(
          (this.db
            .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND folder = ?`)
            .get(project.id, folder) as { n: number }).n,
        );
      if (count('documents', input.from) + count('files', input.from) === 0) {
        throw new PharosStoreError(`Topic not found: ${input.from}`, 404);
      }
      if (count('documents', input.to) + count('files', input.to) > 0) {
        throw new PharosStoreError(`A topic named "${input.to}" already exists`, 409);
      }
      const docs = this.db
        .prepare('UPDATE documents SET folder = ? WHERE project_id = ? AND folder = ?')
        .run(input.to, project.id, input.from);
      const files = this.db
        .prepare('UPDATE files SET folder = ? WHERE project_id = ? AND folder = ?')
        .run(input.to, project.id, input.from);
      return {
        projectId: project.id,
        from: input.from,
        to: input.to,
        documents: Number(docs.changes),
        files: Number(files.changes),
      };
    });
  }

  private dropIdFromItemListsInTx(column: 'related_docs_json' | 'depends_on_json', id: string): void {
    this.dropIdFromJsonListInTx('items', column, id);
  }

  private dropIdFromJsonListInTx(
    table: 'items' | 'documents' | 'decisions' | 'requests',
    column:
      | 'related_docs_json'
      | 'depends_on_json'
      | 'evidence_json'
      | 'sources_json'
      | 'reference_files_json',
    id: string,
  ): void {
    const rows = this.db
      .prepare(`SELECT id, ${column} AS list FROM ${table} WHERE ${column} LIKE ?`)
      .all(`%${JSON.stringify(id).slice(1, -1)}%`) as Array<{ id: string; list: string }>;
    const update = this.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
    for (const r of rows) {
      const list = safeJsonParse<string[]>(r.list, []);
      if (!list.includes(id)) continue;
      update.run(JSON.stringify(list.filter((x) => x !== id)), r.id);
    }
  }

  // ── Backups & Restore (gap_03) ─────────────────────────────────────────────

  /** Writes a consistent copy of the whole database to `dest` (VACUUM INTO; dest must not exist). */
  writeSnapshot(dest: string): void {
    const escaped = dest.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }

  /**
   * Saves a consistent SQLite snapshot using VACUUM INTO under `<PHAROS_HOME>/backups/`
   * and keeps at most `maxKeep` recent copies.
   */
  backupDatabase(maxKeep = 7): string {
    mkdirSync(this.paths.backupsDir, { recursive: true, mode: 0o700 });
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace('T', '-')
      .replace(/\..+$/, '');
    const suffix = randomBytes(2).toString('hex');
    const filename = `pharos-${stamp}-${suffix}.db`;
    const dest = join(this.paths.backupsDir, filename);
    this.writeSnapshot(dest);

    const existing = this.listBackups();
    for (const old of existing.slice(maxKeep)) {
      try {
        rmSync(old, { force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
    return dest;
  }

  listBackups(): string[] {
    if (!existsSync(this.paths.backupsDir)) return [];
    return readdirSync(this.paths.backupsDir)
      .filter((f) => f.startsWith('pharos-') && f.endsWith('.db'))
      .map((f) => join(this.paths.backupsDir, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs || b.localeCompare(a));
  }

  /**
   * Restores a SQLite backup cleanly into `<PHAROS_HOME>/pharos.db`, saving a pre-restore copy first.
   */
  static restoreDatabase(
    backupPath: string,
    homeOverride?: string,
  ): {
    restoredFrom: string;
    safetyBackupPath: string | null;
  } {
    if (!existsSync(backupPath)) {
      throw new PharosStoreError(`Backup file not found: ${backupPath}`, 404);
    }
    const probe = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const check = probe
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='projects'")
        .get() as { name?: string } | undefined;
      if (!check?.name) {
        throw new PharosStoreError('Backup file is not a valid Pharos database', 400);
      }
    } finally {
      probe.close();
    }

    const paths = resolvePharosPaths(homeOverride);
    ensurePharosDirs(paths);

    let safetyBackupPath: string | null = null;
    const tmpRestorePath = `${paths.dbPath}.restore-${randomBytes(6).toString('hex')}.tmp`;
    const resolvedBackupSource = (() => {
      try {
        return realpathSync(backupPath);
      } catch {
        return resolve(backupPath);
      }
    })();
    let lockDb: DatabaseSync | null = null;
    try {
      // Stage the backup copy before taking locks or pruning old backups so retention cleanup
      // can never delete the source file being restored.
      copyFileSync(backupPath, tmpRestorePath);

      if (existsSync(paths.dbPath)) {
        // Acquire and hold an EXCLUSIVE SQLite lock across the safety backup AND atomic file swap
        // (on POSIX; Windows releases right before rename because SQLite on Windows omits delete sharing).
        lockDb = new DatabaseSync(paths.dbPath);
        try {
          lockDb.exec('PRAGMA busy_timeout = 0');
          lockDb.exec('PRAGMA locking_mode = EXCLUSIVE');
          lockDb.exec('BEGIN EXCLUSIVE');
          lockDb.exec('COMMIT');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/locked|busy/i.test(msg)) {
            throw new PharosStoreError(
              'Cannot restore database while Pharos is running (database is locked). Stop the active Pharos server first and retry.',
              409,
            );
          }
          throw err;
        }

        const hasProjectsTable = lockDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='projects'")
          .get() as { name?: string } | undefined;
        const projectCount = hasProjectsTable?.name
          ? ((lockDb.prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number } | undefined)
              ?.count ?? 0)
          : 0;
        const hasSettingsTable = lockDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspace_settings'")
          .get() as { name?: string } | undefined;
        const settingsCount = hasSettingsTable?.name
          ? ((
              lockDb
                .prepare('SELECT COUNT(*) AS count FROM workspace_settings')
                .get() as { count: number } | undefined
            )?.count ?? 0)
          : 0;
        if (projectCount > 0 || settingsCount > 0) {
          mkdirSync(paths.backupsDir, { recursive: true, mode: 0o700 });
          const stamp = new Date()
            .toISOString()
            .replace(/[-:]/g, '')
            .replace('T', '-')
            .replace(/\..+$/, '');
          const suffix = randomBytes(2).toString('hex');
          const dest = join(paths.backupsDir, `pharos-${stamp}-${suffix}.db`);
          const escaped = dest.replace(/'/g, "''");
          lockDb.exec(`VACUUM INTO '${escaped}'`);
          safetyBackupPath = dest;

          const existingBackups = readdirSync(paths.backupsDir)
            .filter((f) => f.startsWith('pharos-') && f.endsWith('.db'))
            .map((f) => join(paths.backupsDir, f))
            .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs || b.localeCompare(a));
          for (const old of existingBackups.slice(14)) {
            const resolvedOld = (() => {
              try {
                return realpathSync(old);
              } catch {
                return resolve(old);
              }
            })();
            if (resolvedOld === resolvedBackupSource) continue;
            try {
              rmSync(old, { force: true });
            } catch {
              // Ignore cleanup errors
            }
          }
        }

        // Switch the old inode out of WAL mode before swapping so closing lockDb never unlinks
        // a newly-created -wal/-shm sidecar on the restored database.
        lockDb.exec('PRAGMA journal_mode = DELETE');

        if (process.platform === 'win32') {
          lockDb.close();
          lockDb = null;
        }
      }

      rmSync(`${paths.dbPath}-wal`, { force: true });
      rmSync(`${paths.dbPath}-shm`, { force: true });
      renameSync(tmpRestorePath, paths.dbPath);
    } catch (err) {
      try {
        rmSync(tmpRestorePath, { force: true });
      } catch {
        // Ignore temp cleanup errors
      }
      throw err;
    } finally {
      if (lockDb) {
        try {
          lockDb.close();
        } catch {
          // Ignore close error
        }
      }
    }

    return { restoredFrom: backupPath, safetyBackupPath };
  }
}
