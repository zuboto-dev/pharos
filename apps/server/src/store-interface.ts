import type { Readable } from 'node:stream';
import type {
  AnswerDecisionInput,
  AskDecisionInput,
  AttachFileInput,
  AttachedFile,
  CreateDocumentCommentInput,
  CreateItemCommentInput,
  CreateProjectInput,
  CreateRequestInput,
  Decision,
  DecisionComment,
  DeclineDecisionInput,
  DeferDecisionInput,
  DeploymentEnvironment,
  DeploymentStageKey,
  DocumentComment,
  DocumentDiffResponse,
  DocumentFieldValuesMap,
  DocumentMeta,
  DocumentRecord,
  DocumentRevisionsResponse,
  FileLocationType,
  FolderSummary,
  FrictionEventInput,
  FrictionEventRecord,
  FrictionSummary,
  Item,
  ItemComment,
  ListInboxInput,
  MentionGroup,
  PharosErrorCode,
  Project,
  ProjectProgressSummary,
  PublishDocumentInput,
  RenameSectionInput,
  RenameTitleInput,
  RenameTopicInput,
  ReorderSidebarInput,
  ReportRequest,
  ResolveCommentInput,
  ReviewConfirmation,
  ReviewGateStatus,
  ReviewItemInput,
  ReviewPolicy,
  UpdateCommentInput,
  UiPreferences,
  UpdateUiPreferencesInput,
  WorkspaceReviewMode,
  SearchWorkspaceInput,
  SearchWorkspaceResponse,
  SetArchivedInput,
  ResolveTidySuggestionsInput,
  TidySuggestion,
  UpdateDocumentPlacementInput,
  SidebarReorderEntry,
  Stage,
  SubprojectRollup,
  UpdateDocumentFieldsInput,
  UpdateDocumentMetadataInput,
  UpdateFileLocationInput,
  UpdateMentionGroupsInput,
  UpdateProjectAppearanceInput,
  UpdateProjectInput,
  UpdateProjectParentInput,
  UpsertDeploymentEnvironmentInput,
  UpsertProgressInput,
  WorkspaceData,
} from '@pharos/schema';
import type { AgentConnection } from './agent-connection.js';
import type { PharosPaths } from './paths.js';

export type { DocumentMeta, DocumentRecord };

/**
 * Storage port return helper allowing both synchronous backends (such as the default
 * `node:sqlite` `PharosStore`) and asynchronous backends (such as Postgres + S3/R2)
 * to implement `PharosStorePort` cleanly.
 */
export type MaybePromise<T> = T | Promise<T>;

/**
 * Domain error thrown by `PharosStorePort` implementations and mapped directly to
 * HTTP status codes by `createPharosHttpServer`.
 */
export class PharosStoreError extends Error {
  readonly statusCode: number;
  readonly code?: PharosErrorCode;

  constructor(message: string, statusCode = 400, code?: PharosErrorCode) {
    super(message);
    this.name = 'PharosStoreError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface StoredFileContent {
  file: AttachedFile;
  mimeType: string;
  rawMimeType?: string;
  buffer: Buffer;
}

/**
 * Lightweight descriptor for streaming stored file bytes (including HTTP 206 byte ranges)
 * without buffering large media files in memory.
 */
export interface StoredFileDescriptor {
  file: AttachedFile;
  mimeType: string;
  rawMimeType?: string;
  sizeBytes: number;
  absPath?: string;
  buffer?: Buffer;
}

export type DocumentTargetPrecondition =
  | {
      /** Fails 409 if the reserved document ID already exists. */
      mode: 'create';
    }
  | {
      /** Fails 409 if the target document is missing or its edit fingerprint changed since prepare time. */
      mode: 'update';
      expectedFingerprint: string;
    };

export interface PublishTargetInspection {
  /** Canonical resolved project ID. */
  projectId: string;
  /** True if the requested document ID already exists in this project. */
  exists: boolean;
  /** Canonical edit-state fingerprint when `exists` is true, else `null`. */
  fingerprint: string | null;
}

export interface AttachFileOptions {
  /**
   * Whether server-local `sourcePath` disk reads are permitted for this request.
   * Network transports (`POST /api/files`, Streamable HTTP `/mcp`) disable `sourcePath`
   * by default unless `importRoots` (`PHAROS_IMPORT_ROOTS`) is explicitly configured.
   */
  allowSourcePath?: boolean;
  /**
   * Explicit allowlist of canonical root directories from which `sourcePath` reads
   * are allowed. When non-empty, `sourcePath` must resolve inside one of these roots.
   */
  importRoots?: readonly string[];
  /** Optional upper bound in bytes enforced on inline contentText/contentBase64 and sourcePath uploads. */
  maxBytes?: number;
}

export interface AskDecisionOptions {
  /** Reject transitions that close an existing open decision card (enforced for MCP callers). */
  forbidClosingOpenDecision?: boolean;
  /** Reject any modification to an already-resolved decision card (enforced for MCP callers). */
  forbidModifyingResolvedDecision?: boolean;
}

export interface ProjectSummaryRow {
  id: string;
  name: string;
  slug: string;
  category: string;
  summary: string;
  goal: string;
  status: Project['status'];
  parentProjectId: string | null;
  pinned: boolean;
  archivedAt: string | null;
  sortOrder: number;
  sectionName: string | null;
  subprojectCount: number;
  subprojectRollup: SubprojectRollup | null;
  isSample: boolean;
  currentStage: string | null;
  progressPercent: number;
  completedStages: number;
  totalStages: number;
  openDecisions: number;
  openRequests: number;
  documentCount: number;
  fileCount: number;
  nextDeadline: { title: string; dueDate: string; daysUntil: number } | null;
  lastViewedAt: string | null;
  updatedAt: string;
}

export interface ListProjectsSummaryFilter {
  status?: Project['status'];
  category?: string;
  parentProjectId?: string;
}

export type ProjectParentSummary = Pick<Project, 'id' | 'name' | 'slug' | 'category' | 'status'>;

export type ProjectSnapshotDocument = DocumentMeta & {
  reportUrl: string;
};

export interface ProjectSnapshotFile {
  id: string;
  name: string;
  folder: string;
  topic: string;
  fileType: AttachedFile['fileType'];
  sizeLabel: string;
  hasContent: boolean;
  locationType: FileLocationType;
  location: string | null;
  certainty: AttachedFile['certainty'];
  summary: string;
  updatedAt: string;
  contentUrl: string | null;
}

export interface ProjectSnapshot {
  project: Project;
  parentProject: ProjectParentSummary | null;
  subprojects: ProjectSummaryRow[];
  subprojectRollup: SubprojectRollup | null;
  progress: ProjectProgressSummary;
  stages: Stage[];
  items: Item[];
  folders: FolderSummary[];
  topics: FolderSummary[];
  documents: ProjectSnapshotDocument[];
  files: ProjectSnapshotFile[];
  openRequests: ReportRequest[];
  decisions: Decision[];
  /** Open archive and dismiss suggestions waiting for the owner. */
  tidySuggestions?: TidySuggestion[];
}

export type ListInboxOptions = ListInboxInput;

export type InboxRequestRow = ReportRequest & { projectName: string };
export type InboxDecisionRow = Decision & { projectName: string };

export interface ReadyTaskRow {
  id: string;
  projectId: string;
  projectName?: string;
  title: string;
  stageId: string | null;
  inActiveStage: boolean;
  kind?: Item['kind'];
  priority?: Item['priority'];
  assignee?: string;
  reviewers?: string[];
  dueDate?: string;
  doneWhen?: string;
}

export interface ReviewTaskRow {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  stageId: string | null;
  kind: Item['kind'];
  status: Item['status'];
  priority?: Item['priority'];
  assignee?: string;
  claimedBy?: string;
  claimedAt?: string;
  reviewers: string[];
  reviewPolicy?: ReviewPolicy;
  reviewConfirmations?: ReviewConfirmation[];
  reviewSatisfied?: boolean;
  updatedAt: string;
  openReviewNoteCount: number;
}

export interface ReviewItemResult {
  item: Item;
  projectId: string;
  reviewGate: ReviewGateStatus;
}

export interface InboxNoteRow {
  id: string;
  projectId: string;
  projectName: string;
  targetKind: 'item' | 'document' | 'decision';
  targetId: string;
  targetTitle: string;
  author: string;
  to?: string;
  body: string;
  claimedBy?: string;
  relatedItemId?: string;
  /** Present only on document notes with exactly one open decision in the same project. */
  decisionId?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  createdAt: string;
}

export interface InboxResult {
  openRequestCount: number;
  openDecisionCount: number;
  openNoteCount: number;
  needsReviewCount?: number;
  requests: InboxRequestRow[];
  decisions: InboxDecisionRow[];
  ready: ReadyTaskRow[];
  needsReview?: ReviewTaskRow[];
  notes: InboxNoteRow[];
}

export interface UpsertProgressResult {
  project: Project;
  stageIds: string[];
  itemIds: string[];
  commentIds: string[];
  resolvedCommentIds?: string[];
  /** Non-blocking hints when a newly posted comment is too long for narrow side panels. */
  commentWarnings?: string[];
  /** Tidy suggestions saved (or refreshed) by this call; they wait for the owner. */
  tidySuggestionIds?: string[];
  withdrawnTidySuggestionIds?: string[];
}

export interface UpdateDocumentPlacementResult {
  id: string;
  projectId: string;
  title: string;
  topic: string;
  parentDocumentId: string | null;
  sortOrder: number;
  supersededBy: string | null;
  /** Set when the new topic is almost the same as one already in the project. */
  topicWarning?: string;
}

export interface ResolveTidySuggestionsResult {
  action: ResolveTidySuggestionsInput['action'];
  /** Pass to `undo` to take this answer back. Null when nothing was answered, and for undo. */
  resolutionId: string | null;
  /** Suggestions this call answered (or, for undo, reopened). */
  ids: string[];
  /** Left alone because the report or card had already changed. */
  skippedIds: string[];
  projectIds: string[];
}

export interface PublishDocumentResult {
  document: DocumentRecord;
  qualityWarnings: string[];
  fulfilledRequestId?: string;
  linkedItemIds: string[];
  autoLinkedItemIds?: string[];
  autoLinkedFileIds?: string[];
  suggestedItems?: Array<{ id: string; title: string; status: Item['status'] }>;
}

export interface ResolvedCommentResult {
  commentId: string;
  targetKind: 'item' | 'document' | 'decision';
  targetId: string;
  projectId: string;
  resolvedAt: string;
  resolvedBy: string;
}

export interface UpdatedCommentResult {
  commentId: string;
  targetKind: 'item' | 'document' | 'decision';
  targetId: string;
  projectId: string;
  comment: ItemComment | DocumentComment | DecisionComment;
}

export interface MarkProjectViewedResult {
  projectId: string;
  previousLastViewedAt: string | null;
  lastViewedAt: string;
}

export interface MarkDocumentViewedResult {
  documentId: string;
  projectId: string;
  previousLastViewedAt: string | null;
  lastViewedAt: string;
  previousLastViewedRevision?: number | null;
  lastViewedRevision?: number | null;
}

/** Result of `markDocumentUnread`: both read-state fields are cleared back to "never opened". */
export interface MarkDocumentUnreadResult {
  documentId: string;
  projectId: string;
  previousLastViewedAt: string | null;
  previousLastViewedRevision: number | null;
  lastViewedAt: null;
  lastViewedRevision: null;
}

export interface DocumentRevisionHtmlResult {
  documentId: string;
  revisionNumber: number;
  title: string;
  html: string;
  createdAt: string;
  projectId?: string;
}

export interface GetDocumentRevisionDiffOptions {
  fromRevision?: number;
  toRevision?: number;
  /** When true, if `fromRevision` was pruned, gracefully fall back to the oldest retained snapshot < `toRevision`. */
  allowFallback?: boolean;
}

export interface UpdateDocumentFieldsResult {
  documentId: string;
  projectId: string;
  fieldValues: DocumentFieldValuesMap;
  updatedAt: string;
}

export interface DeleteProjectResult {
  deletedProjectId: string;
  detachedSubprojectIds: string[];
}

export interface ReorderSidebarResult {
  projects: Project[];
  previous: SidebarReorderEntry[];
}

export interface RenameSectionResult {
  from: string;
  to: string;
  updatedCount: number;
  previous: SidebarReorderEntry[];
}

export interface DeleteSectionResult {
  sectionName: string;
  updatedCount: number;
  previous: SidebarReorderEntry[];
}

export interface RenamedEntityResult {
  id: string;
  projectId: string;
  title: string;
}

export interface GetWorkspaceOptions {
  /**
   * When true, omits full report HTML bodies for non-board documents (setting `html: ''`,
   * `htmlOmitted: true`, and lightweight `htmlHash` / `sectionTitles` metadata) to keep
   * workspace and SSE refresh payloads compact.
   */
  slim?: boolean;
  /**
   * When false alongside `slim: true`, skips computing `htmlHash` / `sectionTitles`
   * (used internally by `listInbox`, `listProjectsSummary`, and `getProjectSnapshot`).
   */
  includeMeta?: boolean;
}

export interface DeleteDocumentResult {
  deletedDocumentId: string;
  projectId: string;
}

export interface DeleteItemResult {
  deletedItemId: string;
  projectId: string;
}

export interface ForceReleaseClaimOptions {
  /** When true (default), resets an `in_progress` item back to `open` so another agent can pick it up cleanly. */
  reopenIfInProgress?: boolean;
  /** Optional optimistic claim guard: throws 409 Conflict if held by another agent. */
  expectedClaimedBy?: string;
  /** Optional optimistic claim guard: throws 409 Conflict if reacquired with a different timestamp. */
  expectedClaimedAt?: string;
}

export interface ForceReleaseClaimResult {
  id: string;
  projectId: string;
  previousClaimedBy: string | null;
  previousClaimedAt: string | null;
  status: Item['status'];
  released: boolean;
}

export interface UiPreferencesResult {
  preferences: UiPreferences;
  persisted: boolean;
  /** Monotonic server write revision (0 when no row has been persisted yet). */
  revision: number;
  /** Instance/generation epoch; clients reset their revision baseline whenever epoch changes (e.g. restart or DB restore). */
  epoch?: string;
}

export interface UpdateUiPreferencesOptions {
  /** When true, only persist if no valid preferences row exists yet (atomic first-time migration). */
  ifAbsent?: boolean;
}

export interface UpdateUiPreferencesResult extends UiPreferencesResult {
  /** False when `ifAbsent: true` matched an already-persisted row and performed no write. */
  changed: boolean;
}

/** Stored workspace review policy for action tasks (`strict` unless the owner chose `solo`). */
export interface WorkspaceReviewModeResult {
  reviewMode: WorkspaceReviewMode;
  /** When the owner last saved the mode; null when nothing valid is stored (default `strict`). */
  updatedAt: string | null;
}

export interface SetWorkspaceReviewModeResult extends WorkspaceReviewModeResult {
  /** False when the requested mode was already in effect and nothing was written. */
  changed: boolean;
}

export interface DeleteFileResult {
  deletedFileId: string;
  projectId: string;
}

export interface DeploymentUpdateGuard {
  /** Reject/skip the write if the environment's current `updatedAt` (or null) changed since snapshot. */
  expectedUpdatedAt?: string | null;
  /** Reject/skip the write if the environment's `healthUrl` (or null) changed since snapshot. */
  expectedHealthUrl?: string | null;
  /** Skip the write if the incoming `checkedAt` is older than the stored `checkedAt`. */
  requireNewerCheckedAt?: boolean;
}

export interface UpsertProjectDeploymentsOptions {
  defaultUpdatedBy?: string;
  guards?: Partial<Record<DeploymentStageKey, DeploymentUpdateGuard>>;
}

export interface UpsertProjectDeploymentsResult {
  projectId: string;
  deployments: DeploymentEnvironment[];
  /** Stage keys whose updates were skipped due to optimistic concurrency guards (e.g. stale probe). */
  skippedKeys?: DeploymentStageKey[];
}

export interface SetArchivedResult {
  id: string;
  projectId: string;
  archivedAt: string | null;
}

export interface RenameTopicResult {
  projectId: string;
  from: string;
  to: string;
  documents: number;
  files: number;
}

/** Optional backup metadata surfaced on authenticated `/api/health` responses. */
export interface BackupInfo {
  count: number;
  latestAt: string | null;
}

/**
 * Optional storage metadata returned by non-filesystem or custom storage adapters
 * for authenticated `/api/health` responses.
 */
export interface PasskeyRecord {
  id: string;
  credentialId: string;
  label: string;
  publicKeySpki: string;
  coseAlg: number;
  signCount: number;
  transports: string[];
  aaguid: string | null;
  backedUp: boolean;
  ownerKeyHash: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeySummary {
  id: string;
  label: string;
  coseAlg: number;
  transports: string[];
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CreatePasskeyInput {
  credentialId: string;
  label: string;
  publicKeySpki: string;
  coseAlg: number;
  signCount: number;
  transports: string[];
  aaguid: string | null;
  backedUp: boolean;
  ownerKeyHash: string;
}

export interface DeletePasskeyResult {
  deleted: boolean;
  id: string;
}

export interface StorageHealthSummary {
  backend?: string;
  homeDir?: string;
  dbPath?: string;
  filesDir?: string;
  backupsDir?: string;
  backups?: BackupInfo;
}

/**
 * Storage-agnostic port consumed by `createPharosHttpServer`, `createPharosMcpServer`,
 * and `SseHub`.
 *
 * Implementations should validate mutation payloads against the corresponding
 * `@pharos/schema` `*InputSchema` definitions (throwing `ZodError` for invalid inputs
 * and `PharosStoreError` for domain/HTTP errors such as 404/409/428), and run
 * `validateVisualReportHtml` / `normalizeVisualReportHtml` inside `publishDocument`
 * for any non-MCP writes. The MCP `publish_document` handler also enforces
 * `validateVisualReportHtml` and `GET /reports/:docId` normalizes and frames served HTML
 * as defense in depth.
 */
export interface PharosStorePort {
  /**
   * Optional local filesystem paths (set by local disk-backed stores such as SQLite).
   * Non-filesystem adapters should omit this property.
   */
  readonly paths?: PharosPaths;

  /** Releases database connections or handles on server shutdown. */
  close(): MaybePromise<void>;

  /**
   * Synchronous change counter polled by `SseHub` for cross-process live updates
   * (e.g. SQLite `PRAGMA data_version`). Non-SQLite adapters can return an in-memory
   * monotonic counter or `0` when pushing updates via `sseHub.broadcast(...)`.
   */
  getDataVersion(): number;

  // ── Read Queries ──────────────────────────────────────────────────────────

  getWorkspace(opts?: GetWorkspaceOptions): MaybePromise<WorkspaceData>;
  listProjectsSummary(filter?: ListProjectsSummaryFilter): MaybePromise<ProjectSummaryRow[]>;
  getProjectSnapshot(
    idOrSlug: string,
    opts?: { includeArchived?: boolean },
  ): MaybePromise<ProjectSnapshot>;
  listInbox(opts?: ListInboxOptions): MaybePromise<InboxResult>;
  /** Optional single-document fetch returning full HTML and metadata for on-demand hydration. */
  getDocument?(docId: string): MaybePromise<DocumentRecord>;
  getDocumentHtml(docId: string): MaybePromise<{ title: string; html: string; projectId?: string }>;
  getStoredFileContent(fileId: string): MaybePromise<StoredFileContent>;
  /** Optional zero-buffer descriptor for streaming reads and HTTP 206 byte-range requests. */
  getStoredFileDescriptor?(fileId: string): MaybePromise<StoredFileDescriptor>;
  /** Optional streaming raw binary upload for an already-registered file (e.g. MP4/WebM up to 100 MB). */
  writeStoredFileContent?(
    fileId: string,
    stream: Readable,
    opts?: { mimeType?: string; maxBytes?: number },
  ): Promise<{ file: AttachedFile; projectId: string }>;

  // ── MCP & Shared Mutations ────────────────────────────────────────────────

  /**
   * `context.grantId` is the Edge-verified MCP grant behind the call (HTTP `/mcp` with provenance
   * active); it is never part of the tool input. Adapters that honor it record the claiming and
   * last-mutating grant per task and refuse `confirmReview` from either grant.
   */
  upsertProgress(
    rawInput: UpsertProgressInput,
    context?: { grantId?: string },
  ): MaybePromise<UpsertProgressResult>;
  publishDocument(rawInput: PublishDocumentInput): MaybePromise<PublishDocumentResult>;
  /**
   * Optional placement-only `publish_document` (topic and wiki links, no HTML). Must leave the
   * content, revision, dates, comments and form answers as they are. MCP answers 501 without it.
   */
  updateDocumentPlacement?(
    rawInput: UpdateDocumentPlacementInput,
  ): MaybePromise<UpdateDocumentPlacementResult>;
  /**
   * Optional paired staged-publication capability: inspect target existence & edit fingerprint at
   * `prepareHtmlUpload` time and enforce the captured `DocumentTargetPrecondition` atomically inside
   * `publishDocumentWithPrecondition`. Implement both together to enable staged HTML uploads.
   */
  inspectPublishTarget?(
    projectIdOrSlug: string,
    documentId?: string,
  ): MaybePromise<PublishTargetInspection>;
  publishDocumentWithPrecondition?(
    rawInput: PublishDocumentInput,
    precondition: DocumentTargetPrecondition,
  ): MaybePromise<PublishDocumentResult>;
  attachFile(rawInput: AttachFileInput, opts?: AttachFileOptions): MaybePromise<AttachedFile>;
  /**
   * Declares that `askDecision(input, opts)` atomically enforces `AskDecisionOptions`
   * (`forbidClosingOpenDecision` and `forbidModifyingResolvedDecision`) inside a transaction.
   * MCP refuses `ask_decision` updates by `id` unless this capability is true.
   */
  readonly supportsAtomicMcpDecisionPolicy?: boolean;
  askDecision(rawInput: AskDecisionInput, opts?: AskDecisionOptions): MaybePromise<Decision>;

  // ── Viewer Interactive Mutations ──────────────────────────────────────────

  addItemComment(
    itemId: string,
    rawInput: CreateItemCommentInput,
    author?: string,
  ): MaybePromise<{ comment: ItemComment; projectId: string }>;
  addDocumentComment(
    documentId: string,
    rawInput: CreateDocumentCommentInput,
    author?: string,
  ): MaybePromise<{ comment: DocumentComment; projectId: string }>;
  addDecisionComment(
    decisionId: string,
    rawInput: CreateDocumentCommentInput,
    author?: string,
  ): MaybePromise<{ comment: DecisionComment; projectId: string }>;
  resolveComment(
    commentId: string,
    rawInput?: ResolveCommentInput,
    defaultResolver?: string,
  ): MaybePromise<ResolvedCommentResult>;
  /** Optional owner comment edit (`PATCH /api/comments/:id`; HTTP-only, never MCP). */
  updateComment?(
    commentId: string,
    rawInput: UpdateCommentInput,
    actor?: string,
  ): MaybePromise<UpdatedCommentResult>;

  createRequest(rawInput: CreateRequestInput): MaybePromise<ReportRequest>;
  dismissRequest(requestId: string): MaybePromise<ReportRequest>;

  answerDecision(decisionId: string, rawInput: AnswerDecisionInput): MaybePromise<Decision>;
  deferDecision(decisionId: string, rawInput: DeferDecisionInput): MaybePromise<Decision>;
  declineDecision(decisionId: string, rawInput: DeclineDecisionInput): MaybePromise<Decision>;
  reopenDecision(decisionId: string): MaybePromise<Decision>;

  markProjectViewed(idOrSlug: string): MaybePromise<MarkProjectViewedResult>;
  markDocumentViewed(docId: string, viewedRevision?: number): MaybePromise<MarkDocumentViewedResult>;
  /** Owner "Mark unread": clears last-viewed time and revision so the report shows as never opened. */
  markDocumentUnread?(docId: string): MaybePromise<MarkDocumentUnreadResult>;
  updateDocumentFields(
    docId: string,
    rawInput: UpdateDocumentFieldsInput,
    updatedBy?: string,
  ): MaybePromise<UpdateDocumentFieldsResult>;
  togglePinDocument(docId: string, pinned?: boolean): MaybePromise<DocumentRecord>;

  createProject(rawInput: CreateProjectInput): MaybePromise<Project>;
  updateProject(idOrSlug: string, rawInput: UpdateProjectInput): MaybePromise<Project>;
  deleteProject(idOrSlug: string): MaybePromise<DeleteProjectResult>;
  reorderSidebar(rawInput: ReorderSidebarInput): MaybePromise<ReorderSidebarResult>;
  renameSection(rawInput: RenameSectionInput): MaybePromise<RenameSectionResult>;
  deleteSection(rawName: string): MaybePromise<DeleteSectionResult>;
  updateProjectAppearance(
    idOrSlug: string,
    rawInput: UpdateProjectAppearanceInput,
  ): MaybePromise<Project>;
  updateProjectParent(idOrSlug: string, rawInput: UpdateProjectParentInput): MaybePromise<Project>;
  updateFileLocation(
    fileId: string,
    rawInput: UpdateFileLocationInput,
  ): MaybePromise<{ file: AttachedFile; projectId: string }>;

  // ── Owner Controls (HTTP-only, never exposed as MCP tools) ────────────────

  /** Owner PATCH accepts a title, wiki metadata, or both in a single edit. */
  renameDocument(
    docId: string,
    rawInput: UpdateDocumentMetadataInput,
  ): MaybePromise<
    RenamedEntityResult & Pick<DocumentMeta, 'parentDocumentId' | 'sortOrder' | 'supersededBy'>
  >;
  deleteDocument(docId: string): MaybePromise<DeleteDocumentResult>;
  renameItem(itemId: string, rawInput: RenameTitleInput): MaybePromise<RenamedEntityResult>;
  deleteItem(itemId: string): MaybePromise<DeleteItemResult>;
  /** Optional owner stale-claim release (`POST /api/items/:id/release`; HTTP-only, never MCP). */
  forceReleaseItemClaim?(
    itemId: string,
    opts?: ForceReleaseClaimOptions,
  ): MaybePromise<ForceReleaseClaimResult>;
  /** Optional owner task review confirmation / policy toggle (`POST /api/items/:id/review`; HTTP-only, never MCP). */
  reviewItem?(itemId: string, rawInput: ReviewItemInput): MaybePromise<ReviewItemResult>;
  /** Optional custom `@group` mention definitions (`GET /api/settings/mention-groups`; HTTP-only, never MCP). */
  getMentionGroups?(): MaybePromise<MentionGroup[]>;
  /** Optional custom `@group` mention definitions write (`PUT /api/settings/mention-groups`; HTTP-only, never MCP). */
  saveMentionGroups?(rawInput: UpdateMentionGroupsInput): MaybePromise<MentionGroup[]>;
  /** Optional persistent workspace UI preferences (`GET /api/settings/preferences`; HTTP-only, never MCP). */
  getUiPreferences?(): MaybePromise<UiPreferencesResult>;
  /** Optional partial-merge write for workspace UI preferences (`PUT /api/settings/preferences`; HTTP-only, never MCP). */
  updateUiPreferences?(
    rawInput: UpdateUiPreferencesInput,
    options?: UpdateUiPreferencesOptions,
  ): MaybePromise<UpdateUiPreferencesResult>;
  /**
   * Optional stored workspace review policy (`GET /api/settings/review-mode`; also read by MCP
   * `list_projects` as read-only `workspaceReviewMode`). Missing, unknown, or damaged stored
   * values must read as `strict`. Adapters that omit this method are always `strict`.
   */
  getWorkspaceReviewMode?(): MaybePromise<WorkspaceReviewModeResult>;
  /**
   * Optional owner-only write of the workspace review policy (`PUT /api/settings/review-mode`;
   * HTTP-only, never MCP). Adapters that provide it must apply the stored mode inside
   * `upsertProgress`: `solo` accepts `reviewers: ["owner"]` on action tasks, `strict` requires
   * an independent agent/peer reviewer. No other code path may change the mode.
   */
  setWorkspaceReviewMode?(mode: WorkspaceReviewMode): MaybePromise<SetWorkspaceReviewModeResult>;
  /**
   * Optional atomic single-use consumption of an Edge provenance nonce. Returns `true` when the
   * nonce was unused (or its previous record had expired before `nowSec`) and is now recorded
   * until `expiresAtSec`; `false` when it is a replay. Must persist across restarts and prune
   * expired rows. Required when `PHAROS_PROVENANCE_KEY_ID` / `PHAROS_PROVENANCE_SECRET` are set.
   */
  consumeProvenanceNonce?(
    nonce: string,
    expiresAtSec: number,
    nowSec: number,
  ): MaybePromise<boolean>;
  /** Optional owner file cleanup (`DELETE /api/files/:id?confirm=1`; HTTP-only, never MCP). */
  deleteFile?(fileId: string): MaybePromise<DeleteFileResult>;
  setArchived(
    kind: 'document' | 'item',
    id: string,
    rawInput: SetArchivedInput,
  ): MaybePromise<SetArchivedResult>;
  renameTopic(idOrSlug: string, rawInput: RenameTopicInput): MaybePromise<RenameTopicResult>;
  /**
   * Optional owner answer to agents' tidy suggestions (`POST /api/tidy-suggestions`; HTTP-only,
   * never MCP). `approve` archives the reports and dismisses the cards in one transaction and
   * `undo` puts them back. An adapter that provides it must also store `suggestTidy` inside
   * `upsertProgress`; MCP refuses `suggestTidy` when this method is missing.
   */
  resolveTidySuggestions?(
    rawInput: ResolveTidySuggestionsInput,
  ): MaybePromise<ResolveTidySuggestionsResult>;

  // ── Optional Backend-Specific Capabilities ────────────────────────────────

  /**
   * Optional cross-project full-text search for `GET /api/search` (REST-only).
   * Adapters that omit this method cause `GET /api/search` to return HTTP `501 Not Implemented`.
   */
  searchWorkspace?(rawInput: SearchWorkspaceInput): MaybePromise<SearchWorkspaceResponse>;

  /**
   * Optional local backup file paths (used by authenticated `/api/health` when
   * `getStorageHealth` does not supply `backups`). Omit when backups are managed externally.
   */
  listBackups?(): MaybePromise<string[]>;

  /**
   * Optional consistent SQLite snapshot writer for `GET /api/backup` (streamed as
   * `application/vnd.sqlite3` with a `.db` filename). Non-SQLite backends using
   * external backups or cloud PITR should omit this method so `GET /api/backup`
   * responds with HTTP `501 Not Implemented`.
   */
  writeSnapshot?(dest: string): MaybePromise<void>;

  /**
   * Optional custom storage metadata surfaced on authenticated `/api/health` responses.
   */
  getStorageHealth?(): MaybePromise<StorageHealthSummary>;

  /**
   * Optional persistence seam for `GET /api/agent-connection` (implement together with
   * `recordAgentConnection` so reads and writes use the same backing store). When either
   * method is omitted, `createPharosHttpServer` falls back to `store.paths.homeDir` if
   * present, or an in-memory record for the lifetime of the server.
   */
  readAgentConnection?(): MaybePromise<AgentConnection>;

  /**
   * Optional persistence seam invoked when an MCP client sends `initialize` (implement
   * together with `readAgentConnection`). When either method is omitted,
   * `createPharosHttpServer` falls back to `store.paths.homeDir` if present, or an
   * in-memory record for the lifetime of the server.
   */
  recordAgentConnection?(client: string | null): MaybePromise<AgentConnection>;

  /**
   * Optional local zero-PII UI friction ledger for `POST /api/friction` and
   * `GET /api/friction/summary` (HTTP-only, never exposed on MCP). Adapters that omit
   * these methods return 204 on POST and 501 on GET summary.
   */
  recordFrictionEvent?(rawInput: FrictionEventInput): MaybePromise<FrictionEventRecord>;
  getFrictionSummary?(days?: number): MaybePromise<FrictionSummary>;

  /**
   * Optional report revision history & structural diff seams (HTTP-only, never exposed on MCP).
   * Adapters that omit these methods return HTTP `501 Not Implemented` on revision/diff routes.
   */
  listDocumentRevisions?(docId: string): MaybePromise<DocumentRevisionsResponse>;
  getDocumentRevisionHtml?(
    docId: string,
    revisionNumber: number,
  ): MaybePromise<DocumentRevisionHtmlResult>;
  getDocumentRevisionDiff?(
    docId: string,
    opts?: GetDocumentRevisionDiffOptions,
  ): MaybePromise<DocumentDiffResponse>;

  /**
   * Optional persistent browser session revocation seams (HTTP-only, never exposed on MCP).
   * Persists logged-out session nonces across server restarts until their expiry timestamp.
   */
  revokeSessionNonce?(nonce: string, expiresAtSec: number): MaybePromise<void>;
  isSessionNonceRevoked?(nonce: string, nowSec?: number): MaybePromise<boolean>;

  /**
   * Optional WebAuthn passkey persistence seams (HTTP-only, never exposed on MCP).
   */
  listPasskeys?(): MaybePromise<PasskeyRecord[]>;
  getPasskeyByCredentialId?(credentialId: string): MaybePromise<PasskeyRecord | null>;
  createPasskey?(input: CreatePasskeyInput): MaybePromise<PasskeyRecord>;
  updatePasskeyUsage?(
    id: string,
    signCount: number,
    lastUsedAt: string,
    backedUp?: boolean,
  ): MaybePromise<void>;
  renamePasskey?(id: string, label: string): MaybePromise<PasskeyRecord>;
  deletePasskey?(id: string): MaybePromise<DeletePasskeyResult>;

  /**
   * Optional deployment-environment upsert seam (merged by canonical stage key:
   * local_dev, local_stage, remote_dev, remote_stage, remote_production).
   * Adapters that omit this method return HTTP `501 Not Implemented` on
   * `PATCH /api/projects/:id/deployments` and `POST /api/projects/:id/deployments/probe`.
   */
  upsertProjectDeployments?(
    projectId: string,
    deployments: readonly UpsertDeploymentEnvironmentInput[],
    options?: string | UpsertProjectDeploymentsOptions,
  ): MaybePromise<UpsertProjectDeploymentsResult>;
}
