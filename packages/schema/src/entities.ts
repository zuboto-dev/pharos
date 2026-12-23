import { z } from 'zod';
import { DeploymentEnvironmentSchema } from './deployments.js';

export const AccentColorSchema = z.enum(['blue', 'amber', 'teal', 'rose', 'violet', 'emerald']);
export type AccentColor = z.infer<typeof AccentColorSchema>;

export const PROJECT_ICON_NAMES = [
  'Scale',
  'FileCheck',
  'Briefcase',
  'Rocket',
  'Code',
  'Building2',
  'Landmark',
  'Plane',
  'Megaphone',
  'ShieldCheck',
  'Wallet',
  'Users',
  'Folder',
  'Globe',
  'BookOpen',
  'Compass',
  'Heart',
  'Home',
  'Key',
  'Layers',
  'Lightbulb',
  'Package',
  'Sparkles',
  'Target',
] as const;
export type ProjectIconName = (typeof PROJECT_ICON_NAMES)[number];

const PROJECT_ICON_NAME_SET = new Set<string>(PROJECT_ICON_NAMES);
const EMOJI_GRAPHEME_RE = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|\u20E3)/u;

export function isProjectIconName(value: string): value is ProjectIconName {
  return PROJECT_ICON_NAME_SET.has(value);
}

export function isSingleEmoji(value: string): boolean {
  if (!value || value.length > 32) return false;
  if (!EMOJI_GRAPHEME_RE.test(value)) return false;
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)];
    return segments.length === 1;
  }
  return [...value].length <= 4;
}

export function isValidProjectIcon(value: string): boolean {
  return isProjectIconName(value) || isSingleEmoji(value);
}

export function defaultProjectIconForCategory(category?: string): ProjectIconName {
  const norm = (category ?? '').trim().toLowerCase();
  if (norm === 'legal' || norm.startsWith('legal')) return 'Scale';
  if (norm === 'compliance' || norm.startsWith('compliance')) return 'FileCheck';
  if (norm === 'operations' || norm.startsWith('operation')) return 'Briefcase';
  if (norm === 'strategy' || norm.startsWith('strateg')) return 'Rocket';
  if (norm === 'product' || norm.startsWith('product')) return 'Code';
  return 'Folder';
}

export function resolveProjectIcon(project: { icon?: string; category?: string }): string {
  if (project.icon && isValidProjectIcon(project.icon)) {
    return project.icon;
  }
  return defaultProjectIconForCategory(project.category);
}

export const ProjectIconSchema = z.string().trim().min(1).max(32).refine(isValidProjectIcon, {
  message: 'Icon must be a supported icon name or a single emoji',
});
export type ProjectIcon = z.infer<typeof ProjectIconSchema>;

export const CertaintySchema = z.enum(['confirmed', 'sourced', 'draft']);
export type Certainty = z.infer<typeof CertaintySchema>;

export const ProjectStatusSchema = z.enum([
  'on_track',
  'attention',
  'at_risk',
  'completed',
  'paused',
]);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const ProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().min(1),
  category: z.string().min(1),
  summary: z.string().min(1),
  goal: z.string().min(1),
  status: ProjectStatusSchema,
  accent: AccentColorSchema,
  icon: ProjectIconSchema.optional(),
  parentProjectId: z.string().min(1).nullable().optional(),
  pinned: z.boolean().optional(),
  archivedAt: z.string().min(1).optional(),
  sortOrder: z.number().int().optional(),
  sectionName: z.string().min(1).max(80).optional(),
  currentStageId: z.string().nullable(),
  deployments: z.array(DeploymentEnvironmentSchema).optional(),
  isSample: z.boolean().default(false),
  lastViewedAt: z.string().optional(),
  updatedAt: z.string().min(1),
});
export type Project = z.infer<typeof ProjectSchema>;

export const StageStatusSchema = z.enum(['done', 'active', 'upcoming']);
export type StageStatus = z.infer<typeof StageStatusSchema>;

export const StageSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  order: z.number().int().nonnegative(),
  status: StageStatusSchema,
  summary: z.string().min(1),
  targetDate: z.string().optional(),
  version: z.string().trim().min(1).max(40).optional(),
});
export type Stage = z.infer<typeof StageSchema>;

export const ItemKindSchema = z.enum(['milestone', 'action', 'blocker', 'deadline']);
export type ItemKind = z.infer<typeof ItemKindSchema>;

export const ItemStatusSchema = z.enum(['done', 'in_progress', 'open', 'blocked']);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const ItemPrioritySchema = z.enum(['high', 'normal', 'low']);
export type ItemPriority = z.infer<typeof ItemPrioritySchema>;

export const ReviewPolicySchema = z.enum(['any', 'all']);
export type ReviewPolicy = z.infer<typeof ReviewPolicySchema>;

export const ReviewConfirmationSchema = z.object({
  reviewer: z.string().min(1),
  confirmedAt: z.string().min(1),
  note: z.string().min(1).optional(),
});
export type ReviewConfirmation = z.infer<typeof ReviewConfirmationSchema>;

export const ItemCommentSchema = z.object({
  id: z.string().min(1),
  itemId: z.string().min(1),
  author: z.string().min(1),
  to: z.string().min(1).optional(),
  body: z.string().min(1),
  requiresAck: z.boolean().optional(),
  resolvedAt: z.string().min(1).optional(),
  resolvedBy: z.string().min(1).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1).optional(),
});
export type ItemComment = z.infer<typeof ItemCommentSchema>;

export const ItemSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  stageId: z.string().optional(),
  title: z.string().min(1),
  kind: ItemKindSchema,
  status: ItemStatusSchema,
  dueDate: z.string().optional(),
  summary: z.string().min(1),
  doneWhen: z.string().optional(),
  outcomes: z.array(z.string()).default([]),
  dependsOnItemIds: z.array(z.string()).default([]),
  relatedDocumentIds: z.array(z.string()).default([]),
  evidenceFileIds: z.array(z.string()).default([]),
  claimedBy: z.string().min(1).optional(),
  claimedAt: z.string().min(1).optional(),
  /** Who should do it: a person or an agent name. */
  assignee: z.string().min(1).optional(),
  /** Who checks it when it is done; one or more names. Missing means nobody set. */
  reviewers: z.array(z.string().min(1)).optional(),
  /** Reviewer confirmation rule before status="done": "any" (default, >=1) or "all" (every reviewer). */
  reviewPolicy: ReviewPolicySchema.optional(),
  /** Recorded reviewer confirmations against current reviewers. */
  reviewConfirmations: z.array(ReviewConfirmationSchema).optional(),
  /** Missing means normal. */
  priority: ItemPrioritySchema.optional(),
  /** "owner" or the agent's name; set when the task is created. */
  createdBy: z.string().min(1).optional(),
  createdAt: z.string().min(1).optional(),
  /** Set the first time the task is in progress; never cleared. */
  startedAt: z.string().min(1).optional(),
  /** Set when the task is done; cleared when it is reopened. */
  doneAt: z.string().min(1).optional(),
  /** Set when the owner archives the task: hidden by default, kept. */
  archivedAt: z.string().min(1).optional(),
  comments: z.array(ItemCommentSchema).optional(),
  updatedAt: z.string().min(1),
});
export type Item = z.infer<typeof ItemSchema>;
export type ItemInput = z.input<typeof ItemSchema>;

export const FileTypeSchema = z.enum([
  'pdf',
  'spreadsheet',
  'image',
  'video',
  'audio',
  'document',
  'note',
]);
export type FileType = z.infer<typeof FileTypeSchema>;

export const FileLocationTypeSchema = z.enum(['attached', 'local', 'cloud', 'remote', 'web']);
export type FileLocationType = z.infer<typeof FileLocationTypeSchema>;

// eslint-disable-next-line no-control-regex
const UNSAFE_LOCATION_CHAR_RE = /[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const FORBIDDEN_SCHEME_RE = /^(?:javascript|data|vbscript|file):/i;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[/\\]/;
const REMOTE_URI_RE = /^(?:ssh|sftp|s3|gs|smb):\/\/[^\s]+$/i;
const REMOTE_SCP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]+:\/(?!\/)[^\s]*$/;
const NON_HOST_URI_SCHEME_RE =
  /^(?:http|https|ftp|ftps|mailto|tel|about|blob|ws|wss|ssh|sftp|s3|gs|smb|chrome|edge|safari):/i;
const ANY_URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function isValidRemoteLocation(loc: string): boolean {
  return REMOTE_URI_RE.test(loc) || (REMOTE_SCP_RE.test(loc) && !NON_HOST_URI_SCHEME_RE.test(loc));
}

export function inferFileLocationType(
  location?: string | null,
  hasContent?: boolean,
): FileLocationType {
  const loc = location?.trim();
  if (!loc) return 'attached';
  if (/^https?:\/\//i.test(loc)) {
    if (
      /(?:drive\.google\.com|docs\.google\.com|dropbox\.com|icloud\.com|onedrive\.live\.com|sharepoint\.com|notion\.so|figma\.com|box\.com)/i.test(
        loc,
      )
    ) {
      return 'cloud';
    }
    return 'web';
  }
  if (WINDOWS_DRIVE_RE.test(loc)) {
    return hasContent ? 'attached' : 'local';
  }
  if (!FORBIDDEN_SCHEME_RE.test(loc) && isValidRemoteLocation(loc)) {
    return 'remote';
  }
  return hasContent ? 'attached' : 'local';
}

export function validateFileLocation(
  locationType: FileLocationType | undefined,
  location: string | null | undefined,
): { ok: true } | { ok: false; error: string } {
  const loc = location?.trim();
  if (loc && UNSAFE_LOCATION_CHAR_RE.test(loc)) {
    return { ok: false, error: 'File location must not contain control or direction characters.' };
  }
  if (loc && loc.length > 2000) {
    return { ok: false, error: 'File location exceeds 2000 characters.' };
  }
  if (loc && FORBIDDEN_SCHEME_RE.test(loc)) {
    return {
      ok: false,
      error:
        'Blocked URL scheme in file location (javascript:, data:, vbscript:, and file: are not allowed).',
    };
  }
  if (locationType === 'web' || locationType === 'cloud') {
    if (!loc) {
      return {
        ok: false,
        error: `Files with locationType "${locationType}" must include an http(s) URL in location.`,
      };
    }
    if (!/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(loc)) {
      return {
        ok: false,
        error: `Only valid http:// or https:// URLs are allowed for ${locationType} locations.`,
      };
    }
  } else if (locationType === 'remote') {
    if (!loc || !isValidRemoteLocation(loc)) {
      return {
        ok: false,
        error:
          'Files with locationType "remote" must use ssh/sftp/s3/gs/smb:// or host:/path format.',
      };
    }
  } else if (locationType === 'local') {
    if (!loc) {
      return {
        ok: false,
        error: 'Files with locationType "local" must include a non-empty local path.',
      };
    }
    if (!WINDOWS_DRIVE_RE.test(loc) && ANY_URI_SCHEME_RE.test(loc)) {
      return {
        ok: false,
        error: 'Local file locations must be filesystem paths, not URI schemes.',
      };
    }
  }
  return { ok: true };
}

export const FilePreviewSectionSchema = z.object({
  heading: z.string().min(1),
  rows: z.array(
    z.object({
      label: z.string().min(1),
      value: z.string().min(1),
      badge: z.string().optional(),
    }),
  ),
});
export type FilePreviewSection = z.infer<typeof FilePreviewSectionSchema>;

export const AttachedFileSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  name: z.string().min(1),
  folder: z.string().min(1),
  topic: z.string().min(1).optional(),
  fileType: FileTypeSchema,
  mimeType: z.string().optional(),
  sizeLabel: z.string().min(1),
  hasContent: z.boolean().optional(),
  locationType: FileLocationTypeSchema.optional(),
  location: z.string().trim().min(1).max(2000).optional(),
  certainty: CertaintySchema,
  updatedAt: z.string().min(1),
  summary: z.string().min(1),
  previewSections: z.array(FilePreviewSectionSchema).default([]),
});
export type AttachedFile = z.infer<typeof AttachedFileSchema>;

/** 'board': a report whose HTML carries a `pharos-board` data block, drawn on the project map. */
export const DocumentKindSchema = z.enum(['report', 'brief', 'checklist', 'reference', 'board']);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

export const DOCUMENT_FIELD_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_DOCUMENT_FIELD_KEYS = 100;
export const MAX_DOCUMENT_FIELD_STRING_CHARS = 4000;

const FORBIDDEN_FIELD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidDocumentFieldKey(key: string): boolean {
  return DOCUMENT_FIELD_KEY_RE.test(key) && !FORBIDDEN_FIELD_KEYS.has(key);
}

export const DocumentFieldKeySchema = z.string().refine(isValidDocumentFieldKey, {
  message: 'Invalid field key (use letters, digits, dash, underscore, max 64 chars)',
});

export const DocumentFieldValuePrimitiveSchema = z.union([
  z.string().max(MAX_DOCUMENT_FIELD_STRING_CHARS),
  z.boolean(),
]);
export type DocumentFieldPrimitive = z.infer<typeof DocumentFieldValuePrimitiveSchema>;

export const DocumentFieldEntrySchema = z.object({
  value: DocumentFieldValuePrimitiveSchema,
  updatedAt: z.string().min(1),
  updatedBy: z.string().min(1),
});
export type DocumentFieldEntry = z.infer<typeof DocumentFieldEntrySchema>;

export const DocumentFieldValuesMapSchema = z
  .record(DocumentFieldKeySchema, DocumentFieldEntrySchema)
  .refine((obj) => Object.keys(obj).length <= MAX_DOCUMENT_FIELD_KEYS, {
    message: `At most ${MAX_DOCUMENT_FIELD_KEYS} fields are allowed per report`,
  });
export type DocumentFieldValuesMap = z.infer<typeof DocumentFieldValuesMapSchema>;

export const DocumentFieldValuesInputSchema = z
  .record(DocumentFieldKeySchema, DocumentFieldValuePrimitiveSchema)
  .refine((obj) => Object.keys(obj).length <= MAX_DOCUMENT_FIELD_KEYS, {
    message: `At most ${MAX_DOCUMENT_FIELD_KEYS} fields are allowed per report`,
  });
export type DocumentFieldValuesInput = z.infer<typeof DocumentFieldValuesInputSchema>;
export const DocumentCommentSchema = z.object({
  id: z.string().min(1),
  documentId: z.string().min(1),
  author: z.string().min(1),
  to: z.string().min(1).optional(),
  body: z.string().min(1),
  requiresAck: z.boolean().optional(),
  resolvedAt: z.string().min(1).optional(),
  resolvedBy: z.string().min(1).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1).optional(),
});
export type DocumentComment = z.infer<typeof DocumentCommentSchema>;

export const DocumentSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  folder: z.string().min(1),
  topic: z.string().min(1).optional(),
  parentDocumentId: z.string().min(1).nullable().optional(),
  sortOrder: z.number().int().optional(),
  supersededBy: z.string().min(1).nullable().optional(),
  title: z.string().min(1),
  kind: DocumentKindSchema,
  summary: z.string().min(1),
  takeaway: z.string().min(1),
  certainty: CertaintySchema,
  html: z.string(),
  /** True when the response omitted full report HTML (slim workspace payload); fetch via GET /api/documents/:id. */
  htmlOmitted: z.boolean().optional(),
  /** Short deterministic FNV-1a content key for the report HTML (present in slim payloads for stable caching). */
  htmlHash: z.string().min(1).optional(),
  /** Pre-extracted section titles ([data-section] or h2) so search and previews work without full HTML. */
  sectionTitles: z.array(z.string()).optional(),
  /** True when the report carries a modern or legacy Pharos board block (even when full HTML is omitted). */
  hasBoard: z.boolean().optional(),
  /** Compact extracted board JSON block (detached from full HTML) so map boards render in slim mode. */
  boardJson: z.string().optional(),
  sourceFileIds: z.array(z.string()).default([]),
  qualityWarnings: z.array(z.string()).default([]),
  pinned: z.boolean().default(false),
  fieldValues: DocumentFieldValuesMapSchema.optional(),
  lastViewedAt: z.string().optional(),
  /** Monotonic content revision number (starts at 1; increments only when title/takeaway/HTML changes). */
  revisionNumber: z.number().int().positive().optional(),
  /** Revision number the owner last finished viewing (never exposed in MCP responses). */
  lastViewedRevision: z.number().int().positive().optional(),
  /** ISO timestamp of the last content revision (excludes metadata-only edits like pinning or form fills). */
  lastContentUpdatedAt: z.string().min(1).optional(),
  /** Set when the owner archives the report: hidden by default, kept. */
  archivedAt: z.string().min(1).optional(),
  comments: z.array(DocumentCommentSchema).optional(),
  updatedAt: z.string().min(1),
});
export type DocumentRecord = z.infer<typeof DocumentSchema>;
export type DocumentMeta = Omit<DocumentRecord, 'html'>;
export type PharosDocument = DocumentRecord;

export const RequestKindSchema = z.enum(['new_report', 'update_report', 'question']);
export type RequestKind = z.infer<typeof RequestKindSchema>;

export const RequestStatusSchema = z.enum(['open', 'fulfilled', 'dismissed']);
export type RequestStatus = z.infer<typeof RequestStatusSchema>;

export const ReportRequestSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  documentId: z.string().optional(),
  targetFolder: z.string().min(1),
  prompt: z.string().min(1),
  kind: RequestKindSchema,
  status: RequestStatusSchema,
  referenceFileIds: z.array(z.string()).default([]),
  resultDocumentId: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ReportRequest = z.infer<typeof ReportRequestSchema>;

export const DecisionOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  summary: z.string().min(1),
  tradeoff: z.string().optional(),
  recommended: z.boolean().optional(),
});
export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const DecisionStatusSchema = z.enum(['open', 'decided', 'deferred', 'declined']);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const DecisionActorSchema = z.enum(['owner', 'agent', 'sample']);
export type DecisionActor = z.infer<typeof DecisionActorSchema>;

/** A comment on a decision, kept with the decision (same shape as a report comment). */
export const DecisionCommentSchema = z.object({
  id: z.string().min(1),
  decisionId: z.string().min(1),
  author: z.string().min(1),
  to: z.string().min(1).optional(),
  body: z.string().min(1),
  requiresAck: z.boolean().optional(),
  resolvedAt: z.string().min(1).optional(),
  resolvedBy: z.string().min(1).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1).optional(),
});
export type DecisionComment = z.infer<typeof DecisionCommentSchema>;

export const DecisionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  documentId: z.string().optional(),
  stageId: z.string().optional(),
  title: z.string().min(1),
  context: z.string().min(1),
  options: z.array(DecisionOptionSchema).min(2),
  status: DecisionStatusSchema,
  chosenOptionId: z.string().optional(),
  decidedBy: DecisionActorSchema.optional(),
  ownerNote: z.string().optional(),
  sourceFileIds: z.array(z.string()).default([]),
  dueDate: z.string().optional(),
  comments: z.array(DecisionCommentSchema).optional(),
  updatedAt: z.string().min(1),
});
export type Decision = z.infer<typeof DecisionSchema>;

/**
 * An agent's open suggestion to tidy one thing away: archive a report, or dismiss a decision card
 * that no longer needs an answer. Nothing changes until the owner approves it.
 */
export const TidySuggestionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  kind: z.enum(['report', 'decision']),
  targetId: z.string().min(1),
  targetTitle: z.string().min(1),
  reason: z.string().min(1),
  suggestedBy: z.string().min(1),
  createdAt: z.string().min(1),
});
export type TidySuggestion = z.infer<typeof TidySuggestionSchema>;

export const WorkspaceDataSchema = z.object({
  projects: z.array(ProjectSchema),
  stages: z.array(StageSchema),
  items: z.array(ItemSchema),
  documents: z.array(DocumentSchema),
  requests: z.array(ReportRequestSchema),
  decisions: z.array(DecisionSchema),
  files: z.array(AttachedFileSchema),
  /** Open suggestions only. Absent when the server does not support them. */
  tidySuggestions: z.array(TidySuggestionSchema).optional(),
});
export type WorkspaceData = z.infer<typeof WorkspaceDataSchema>;
export type WorkspaceDataInput = z.input<typeof WorkspaceDataSchema>;
