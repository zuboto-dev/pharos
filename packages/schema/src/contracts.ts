import { z } from 'zod';
import { UpsertDeploymentEnvironmentInputSchema } from './deployments.js';
import { MAX_REPORT_HTML_BYTES } from './html-safety.js';
import {
  AccentColorSchema,
  CertaintySchema,
  DecisionActorSchema,
  DecisionOptionSchema,
  DecisionStatusSchema,
  DocumentFieldValuesInputSchema,
  DocumentKindSchema,
  FileLocationTypeSchema,
  FilePreviewSectionSchema,
  FileTypeSchema,
  ItemKindSchema,
  ItemPrioritySchema,
  ItemStatusSchema,
  ProjectIconSchema,
  ProjectStatusSchema,
  RequestKindSchema,
  ReviewPolicySchema,
  StageStatusSchema,
} from './entities.js';

// ── REST API inputs (used by desktop viewer) ─────────────────────────────────

export const CreateRequestInputSchema = z.object({
  projectId: z.string().min(1),
  documentId: z.string().min(1).optional(),
  targetFolder: z.string().trim().min(1).default('General'),
  targetTopic: z.string().trim().min(1).optional(),
  prompt: z.string().trim().min(1).max(4000),
  kind: RequestKindSchema.default('new_report'),
  referenceFileIds: z.array(z.string().min(1)).default([]),
});
export type CreateRequestInput = z.infer<typeof CreateRequestInputSchema>;

export const AnswerDecisionInputSchema = z.object({
  chosenOptionId: z.string().min(1),
  ownerNote: z.string().max(2000).optional(),
});
export type AnswerDecisionInput = z.infer<typeof AnswerDecisionInputSchema>;

export const DeferDecisionInputSchema = z.object({
  ownerNote: z.string().max(2000).optional(),
});
export type DeferDecisionInput = z.infer<typeof DeferDecisionInputSchema>;

export const DeclineDecisionInputSchema = z.object({
  ownerNote: z.string().max(2000).optional(),
});
export type DeclineDecisionInput = z.infer<typeof DeclineDecisionInputSchema>;

export const CreateItemCommentInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  to: z.string().trim().min(1).max(4000).optional(),
});
export type CreateItemCommentInput = z.infer<typeof CreateItemCommentInputSchema>;

export const UpdateProjectAppearanceInputSchema = z
  .object({
    icon: ProjectIconSchema.nullable().optional(),
    accent: AccentColorSchema.optional(),
  })
  .refine((v) => v.icon !== undefined || v.accent !== undefined, {
    message: 'Provide icon or accent to update',
  });
export type UpdateProjectAppearanceInput = z.infer<typeof UpdateProjectAppearanceInputSchema>;

export const UpdateDocumentFieldsInputSchema = z.object({
  values: DocumentFieldValuesInputSchema,
});
export type UpdateDocumentFieldsInput = z.infer<typeof UpdateDocumentFieldsInputSchema>;

export const CreateDocumentCommentInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  to: z.string().trim().min(1).max(4000).optional(),
});
export type CreateDocumentCommentInput = z.infer<typeof CreateDocumentCommentInputSchema>;

export const ResolveCommentInputSchema = z.object({
  resolvedBy: z.string().trim().min(1).max(120).optional(),
});
export type ResolveCommentInput = z.infer<typeof ResolveCommentInputSchema>;

export const UpdateCommentInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  to: z.string().trim().min(1).max(4000).nullable().optional(),
});
export type UpdateCommentInput = z.infer<typeof UpdateCommentInputSchema>;

export const UpdateFileLocationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    locationType: FileLocationTypeSchema.optional(),
    location: z.string().trim().min(1).max(2000).nullable().optional(),
    topic: z.string().trim().min(1).optional(),
    folder: z.string().trim().min(1).optional(),
    summary: z.string().trim().min(1).optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.locationType !== undefined ||
      v.location !== undefined ||
      v.topic !== undefined ||
      v.folder !== undefined ||
      v.summary !== undefined,
    { message: 'Provide name, locationType, location, topic, folder, or summary to update.' },
  );
export type UpdateFileLocationInput = z.infer<typeof UpdateFileLocationInputSchema>;

export const UpdateProjectParentInputSchema = z.object({
  parentProjectId: z.string().trim().min(1).nullable(),
});
export type UpdateProjectParentInput = z.infer<typeof UpdateProjectParentInputSchema>;

const OptionalSectionNameSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().min(1).max(80).nullable(),
);

export const CreateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(80).optional(),
  summary: z.string().trim().min(1).max(500).optional(),
  goal: z.string().trim().min(1).max(500).optional(),
  status: ProjectStatusSchema.optional(),
  accent: AccentColorSchema.optional(),
  icon: ProjectIconSchema.optional(),
  parentProjectId: z.string().trim().min(1).nullable().optional(),
  sectionName: OptionalSectionNameSchema.optional(),
  pinned: z.boolean().optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;

export const UpdateProjectInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    goal: z.string().trim().min(1).max(500).optional(),
    status: ProjectStatusSchema.optional(),
    accent: AccentColorSchema.optional(),
    icon: ProjectIconSchema.nullable().optional(),
    parentProjectId: z.string().trim().min(1).nullable().optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    sectionName: OptionalSectionNameSchema.optional(),
    sortOrder: z.number().int().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.category !== undefined ||
      v.summary !== undefined ||
      v.goal !== undefined ||
      v.status !== undefined ||
      v.accent !== undefined ||
      v.icon !== undefined ||
      v.parentProjectId !== undefined ||
      v.pinned !== undefined ||
      v.archived !== undefined ||
      v.sectionName !== undefined ||
      v.sortOrder !== undefined,
    { message: 'Provide at least one project field to update.' },
  );
export type UpdateProjectInput = z.infer<typeof UpdateProjectInputSchema>;

export const SidebarReorderEntrySchema = z.object({
  projectId: z.string().trim().min(1),
  sortOrder: z.number().int(),
  sectionName: OptionalSectionNameSchema.optional(),
  parentProjectId: z.string().trim().min(1).nullable().optional(),
  pinned: z.boolean().optional(),
});
export type SidebarReorderEntry = z.infer<typeof SidebarReorderEntrySchema>;

export const ReorderSidebarInputSchema = z.object({
  updates: z.array(SidebarReorderEntrySchema).min(1).max(200),
});
export type ReorderSidebarInput = z.infer<typeof ReorderSidebarInputSchema>;

export const RenameSectionInputSchema = z
  .object({
    from: z.string().trim().min(1).max(80),
    to: z.string().trim().min(1).max(80),
  })
  .refine((v) => v.from !== v.to, { message: 'New section name must differ from current name.' });
export type RenameSectionInput = z.infer<typeof RenameSectionInputSchema>;

/** The owner renames a report or a task from the web app (HTTP only; no agent tool). */
export const RenameTitleInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export type RenameTitleInput = z.infer<typeof RenameTitleInputSchema>;

/** The owner archives or brings back a report or a task (HTTP only; no agent tool). */
export const SetArchivedInputSchema = z.object({ archived: z.boolean() });
export type SetArchivedInput = z.infer<typeof SetArchivedInputSchema>;

/** The owner confirms/revokes their review, switches reviewPolicy ("any" | "all"), or marks a satisfied task done (HTTP only; no agent tool). */
export const ReviewItemInputSchema = z
  .object({
    action: z.enum(['confirm', 'revoke']).optional(),
    note: z.string().trim().min(1).max(1000).optional(),
    reviewPolicy: ReviewPolicySchema.optional(),
    markDone: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === undefined && v.reviewPolicy === undefined && v.markDone !== true) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide action ("confirm" | "revoke"), reviewPolicy ("any" | "all"), or markDone: true.',
      });
    }
    if (v.action === 'revoke' && v.markDone === true) {
      ctx.addIssue({
        code: 'custom',
        path: ['markDone'],
        message: 'Cannot combine action="revoke" with markDone=true.',
      });
    }
    if (v.note !== undefined && v.action !== 'confirm') {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'Review note can only be provided with action="confirm".',
      });
    }
  });
export type ReviewItemInput = z.infer<typeof ReviewItemInputSchema>;

/** The owner renames a topic within one project: its reports and sources move with it. */
export const RenameTopicInputSchema = z
  .object({
    from: z.string().trim().min(1).max(120),
    to: z.string().trim().min(1).max(120),
  })
  .refine((v) => v.from !== v.to, { message: 'New topic name must differ from current name.' });
export type RenameTopicInput = z.infer<typeof RenameTopicInputSchema>;

// ── Cross-Project Global Search (REST API only; never an MCP tool) ───────────

export const SEARCH_RESULT_KINDS = ['project', 'document', 'item', 'decision', 'file'] as const;
export const SearchResultKindSchema = z.enum(SEARCH_RESULT_KINDS);
export type SearchResultKind = z.infer<typeof SearchResultKindSchema>;

export const MAX_SEARCH_QUERY_CHARS = 200;
export const DEFAULT_SEARCH_LIMIT = 30;
export const MAX_SEARCH_LIMIT = 100;

export const SearchWorkspaceInputSchema = z.object({
  q: z.string().trim().min(1).max(MAX_SEARCH_QUERY_CHARS),
  projectId: z.string().trim().min(1).optional(),
  kinds: z.array(SearchResultKindSchema).min(1).optional(),
  state: z.enum(['open', 'done']).optional(),
  updatedAfter: z.string().trim().min(1).optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional(),
});
export type SearchWorkspaceInput = z.infer<typeof SearchWorkspaceInputSchema>;

export const SearchResultSchema = z.object({
  kind: SearchResultKindSchema,
  id: z.string().min(1),
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  title: z.string().min(1),
  snippet: z.string(),
  score: z.number().finite().nonnegative(),
  archived: z.boolean(),
  updatedAt: z.string().min(1),
  routeHint: z.string().min(1),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export const SearchWorkspaceResponseSchema = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT),
  results: z.array(SearchResultSchema),
});
export type SearchWorkspaceResponse = z.infer<typeof SearchWorkspaceResponseSchema>;

// ── 8 MCP Tool Contracts (Hard Cap = 8 Tools per Charter §4) ─────────────────

export const MCP_TOOL_NAMES = [
  'list_projects',
  'project_snapshot',
  'list_inbox',
  'upsert_progress',
  'publish_document',
  'attach_file',
  'ask_decision',
  'read_document',
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export const ListProjectsInputSchema = z.object({
  status: ProjectStatusSchema.optional(),
  category: z.string().min(1).optional(),
  parentProjectId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Filter by parent project ID or slug, or "root" for top-level projects only'),
});
export type ListProjectsInput = z.infer<typeof ListProjectsInputSchema>;

export const ProjectSnapshotInputSchema = z.object({
  projectId: z
    .string()
    .min(1)
    .describe('Project ID or slug (e.g. "prj_permit" or "studio-permit-launch")'),
});
export type ProjectSnapshotInput = z.infer<typeof ProjectSnapshotInputSchema>;

export const ReadDocumentInputSchema = z
  .object({
    documentId: z.string().trim().min(1).optional().describe('Report ID (doc_…)'),
    fileId: z.string().trim().min(1).optional().describe('Stored text file ID (file_…)'),
    section: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe('Read one section: its title, a unique part of the title, or its outline number'),
    cursor: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .optional()
      .describe('nextCursor from the previous page; it already remembers the section'),
    maxChars: z
      .number()
      .int()
      .min(1_000)
      .max(40_000)
      .optional()
      .describe('Page size in characters (default 12000, about 3000 tokens)'),
  })
  .superRefine((value, ctx) => {
    if ((value.documentId === undefined) === (value.fileId === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Pass exactly one of documentId or fileId.' });
    }
    if (value.cursor !== undefined && value.section !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Pass section or cursor, not both.' });
    }
  });
export type ReadDocumentInput = z.infer<typeof ReadDocumentInputSchema>;

export const ListInboxInputSchema = z
  .object({
    projectId: z.string().min(1).optional().describe('Optional filter by project ID or slug'),
    forAgent: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(
        'Filter review requests and notes by recipient, including notes addressed to "all" (case-insensitive). For readyScope="claimable", supply the full claim identity (e.g. "claude" or "otopus:claude#7").',
      ),
    readyScope: z
      .enum(['all', 'claimable'])
      .optional()
      .describe(
        'Only filters ready tasks. "all" (default) includes every assignment. "claimable" requires forAgent and includes unassigned work and assignments matching its claim scope.',
      ),
    includeResolved: z
      .boolean()
      .optional()
      .describe(
        'Include recently fulfilled requests, decided/deferred decisions, and resolved notes',
      ),
  })
  .refine((input) => input.readyScope !== 'claimable' || Boolean(input.forAgent), {
    path: ['forAgent'],
    message: 'forAgent is required when readyScope is "claimable".',
  });
export type ListInboxInput = z.infer<typeof ListInboxInputSchema>;

// Note: optional fields omit `.default(...)` so partial updates preserve existing SQLite values (gap_20).
export const UpsertStageInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().trim().min(1),
  order: z.number().int().nonnegative(),
  status: StageStatusSchema,
  summary: z.string().trim().min(1),
  targetDate: z.string().optional(),
  version: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .nullable()
    .optional()
    .describe('Optional release/version label for this stage (e.g. "v0.3", "v0.4", "v1.0"); null clears it'),
});

export type PharosErrorCode =
  | 'CLAIM_CONFLICT'
  | 'ASSIGNEE_MISMATCH'
  | 'REVIEW_GATE_BLOCKED'
  /** An Edge-verified MCP grant tried to act under an agent name other than its own. */
  | 'PROVENANCE_IDENTITY_MISMATCH';

const claimAgent = z.string().trim().min(1).max(120);
export const ItemClaimInputSchema = z.object({
  agent: claimAgent,
  takeover: z
    .boolean()
    .optional()
    .describe('Explicitly take over another agent assignment. The change is recorded on the task.'),
});
export type ItemClaimInput = z.infer<typeof ItemClaimInputSchema>;

export const UpsertItemCommentInputSchema = z
  .object({
    itemId: z.string().min(1).optional(),
    documentId: z.string().min(1).optional(),
    decisionId: z.string().min(1).optional(),
    author: z.string().trim().min(1).max(120),
    to: z
      .string()
      .trim()
      .min(1)
      .max(4000)
      .optional()
      .describe(
        'Optional recipient or comma-separated targets (e.g. "claude", "claude,codex", "owner", "all"). When omitted, inline @tags in body (@claude, @owner, @reviewers, @assignee, @all, or custom groups) are resolved automatically.',
      ),
    body: z.string().trim().min(1).max(4000),
    requiresAck: z
      .boolean()
      .optional()
      .describe(
        'Set true ONLY when the owner must explicitly confirm reading or checking this note (shows a Confirm button until clicked). Omit or false for normal comments, which clear automatically like blue unread dots when the owner opens the thread.',
      ),
  })
  .refine((c) => [c.itemId, c.documentId, c.decisionId].filter(Boolean).length === 1, {
    message: 'Provide exactly one of itemId, documentId or decisionId for each comment.',
  });
export type UpsertItemCommentInput = z.infer<typeof UpsertItemCommentInputSchema>;

export const ResolveCommentActionSchema = z.object({
  commentId: z.string().min(1),
  resolvedBy: z.string().trim().min(1).max(120),
});
export type ResolveCommentAction = z.infer<typeof ResolveCommentActionSchema>;

export const MAX_TIDY_SUGGESTIONS = 50;

export const TidySuggestionInputSchema = z
  .object({
    documentId: z.string().trim().min(1).optional().describe('Report to suggest archiving'),
    decisionId: z.string().trim().min(1).optional().describe('Open decision card to suggest dismissing'),
    suggestedBy: z.string().trim().min(1).max(120).describe('Your agent name'),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('One plain sentence the owner reads beside the title. Required unless withdraw is true.'),
    withdraw: z.boolean().optional().describe('Pass true to take an open suggestion back'),
  })
  .superRefine((val, ctx) => {
    if (Boolean(val.documentId) === Boolean(val.decisionId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide exactly one of documentId or decisionId.',
        path: ['documentId'],
      });
    }
    if (!val.withdraw && !val.reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide a short reason for the suggestion.',
        path: ['reason'],
      });
    }
  });
export type TidySuggestionInput = z.infer<typeof TidySuggestionInputSchema>;

/** Owner answer to open suggestions, or Undo of an earlier answer (HTTP only, never MCP). */
export const ResolveTidySuggestionsInputSchema = z.discriminatedUnion('action', [
  // The Inbox sends every suggestion it lists, so this only bounds a broken request.
  z.object({
    action: z.enum(['approve', 'keep']),
    ids: z.array(z.string().min(1)).min(1).max(10_000),
  }),
  // Undo names one answer, not suggestions: a repeated Undo can never reach a newer answer.
  z.object({ action: z.literal('undo'), resolutionId: z.string().min(1).max(120) }),
]);
export type ResolveTidySuggestionsInput = z.infer<typeof ResolveTidySuggestionsInputSchema>;

export const UpsertItemInputSchema = z.object({
  id: z.string().min(1).optional(),
  stageId: z.string().optional(),
  title: z.string().trim().min(1),
  kind: ItemKindSchema,
  status: ItemStatusSchema,
  dueDate: z.string().optional(),
  summary: z.string().trim().min(1),
  doneWhen: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Observable criterion for when this task counts as done (required when creating a new action task)',
    ),
  outcomes: z.array(z.string().trim().min(1)).optional(),
  dependsOnItemIds: z.array(z.string().min(1)).optional(),
  relatedDocumentIds: z.array(z.string().min(1)).optional(),
  evidenceFileIds: z.array(z.string().min(1)).optional(),
  claim: ItemClaimInputSchema.optional(),
  release: z.object({ agent: claimAgent }).optional(),
  assignee: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .nullable()
    .optional()
    .describe('Who should do it (person or agent name); null clears it'),
  reviewers: z
    .array(z.string().trim().min(1).max(120))
    .max(20)
    .nullable()
    .optional()
    .describe(
      'Who checks it when done (required on action tasks: at least one independent agent/peer reviewer besides "owner", never matching assignee or active claimant; when list_projects reports workspaceReviewMode "solo", ["owner"] alone is accepted; on non-action kinds, [] or null clears them)',
    ),
  reviewer: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .nullable()
    .optional()
    .describe(
      'Older form of reviewers: one name saved as a one-name list (subject to independent peer reviewer rules on action tasks; on non-action kinds, null clears)',
    ),
  reviewPolicy: ReviewPolicySchema.optional().describe(
    'Reviewer confirmation rule required before status="done": "any" (default, at least one listed reviewer confirms) or "all" (every listed reviewer confirms)',
  ),
  confirmReview: z
    .object({
      reviewer: z.string().trim().min(1).max(120),
      note: z.string().trim().min(1).max(1000).optional(),
    })
    .optional()
    .describe(
      'Record reviewer confirmation on an existing task (reviewer must be listed in reviewers and cannot match assignee or active claimant)',
    ),
  revokeReview: z
    .object({
      reviewer: z.string().trim().min(1).max(120),
    })
    .optional()
    .describe('Withdraw a previously recorded reviewer confirmation on a non-done task'),
  priority: ItemPrioritySchema.optional().describe('high, normal or low; a new task is normal'),
  createdBy: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe('Who initiated the task (use your agent name over MCP; "owner" is reserved for UI-created owner tasks); saved only on create'),
  createdAt: z
    .string()
    .min(1)
    .optional()
    .describe('Only to record an older task; otherwise set automatically on create'),
  startedAt: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only to record history; otherwise set automatically the first time it is in progress',
    ),
  doneAt: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only to record history; otherwise set automatically when it is done, cleared when reopened',
    ),
});

export const UpsertProgressInputSchema = z.object({
  project: z
    .object({
      id: z.string().min(1).optional(),
      slug: z.string().trim().min(1).optional(),
      name: z.string().trim().min(1).optional(),
      category: z.string().trim().min(1).optional(),
      summary: z.string().trim().min(1).optional(),
      goal: z.string().trim().min(1).optional(),
      status: ProjectStatusSchema.optional(),
      accent: AccentColorSchema.optional(),
      icon: ProjectIconSchema.optional(),
      parentProjectId: z
        .string()
        .trim()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional parent project ID or slug (strict max depth = 1; pass null to make top-level)',
        ),
      currentStageId: z.string().nullable().optional(),
      isSample: z.boolean().optional(),
    })
    .refine((p) => Boolean(p.id || p.slug || (p.name && p.summary)), {
      message:
        'Provide project.id or project.slug (for updates) or project.name and project.summary (for new projects).',
    }),
  stages: z.array(UpsertStageInputSchema).optional(),
  items: z.array(UpsertItemInputSchema).optional(),
  deployments: z
    .array(UpsertDeploymentEnvironmentInputSchema)
    .max(8)
    .optional()
    .describe(
      'Optional deployment environment updates (local_dev, local_stage, remote_dev, remote_stage, remote_production, cloud_dev, cloud_stage, cloud_production) merged by key; supports optional zone label and planned status',
    ),
  comments: z.array(UpsertItemCommentInputSchema).optional(),
  resolveComments: z.array(ResolveCommentActionSchema).optional(),
  suggestTidy: z
    .array(TidySuggestionInputSchema)
    .max(MAX_TIDY_SUGGESTIONS)
    .optional()
    .describe(
      'Suggest archiving reports or dismissing open decision cards in this project. Nothing changes until the owner approves the list in the Pharos Inbox.',
    ),
});
export type UpsertProgressInput = z.infer<typeof UpsertProgressInputSchema>;

// No defaults here. An omitted field preserves the stored value on re-publish.
const documentWikiFields = {
  parentDocumentId: z
    .string()
    .trim()
    .min(1)
    .nullish()
    .describe(
      'ID of an active root in this project. One child level only. Pass null to make this document a root.',
    ),
  sortOrder: z.number().int().nullish().describe('Integer sibling order. Pass null to reset to 0.'),
  supersededBy: z
    .string()
    .trim()
    .min(1)
    .nullish()
    .describe(
      'ID of the replacement in this project. Cycles are invalid. Pass null to clear the link.',
    ),
};

/** Owner PATCH can update wiki metadata without re-publishing report HTML. */
export const UpdateDocumentMetadataInputSchema = RenameTitleInputSchema.partial()
  .extend(documentWikiFields)
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: 'Provide a title, parentDocumentId, sortOrder or supersededBy.',
  });
export type UpdateDocumentMetadataInput = z.infer<typeof UpdateDocumentMetadataInputSchema>;

/** Agent update of where an existing report sits. Content, comments and answers are not touched. */
export const UpdateDocumentPlacementInputSchema = z.object({
  id: z.string().trim().min(1),
  projectId: z.string().min(1),
  ...documentWikiFields,
  folder: z.string().trim().min(1).optional(),
  topic: z.string().trim().min(1).optional(),
});
export type UpdateDocumentPlacementInput = z.infer<typeof UpdateDocumentPlacementInputSchema>;

const PLACEMENT_KEYS = ['topic', 'folder', 'parentDocumentId', 'sortOrder', 'supersededBy'] as const;
const CONTENT_KEYS = [
  'title',
  'kind',
  'summary',
  'takeaway',
  'certainty',
  'sourceFileIds',
  'relatedItemIds',
  'pinned',
  'fieldValues',
  'requestId',
] as const;

/** True for a publish_document call that only moves an existing report (Mode 4: no HTML at all). */
export function isPlacementOnlyPublish(input: {
  id?: string | undefined;
  html?: unknown;
  prepareHtmlUpload?: unknown;
  htmlUploadId?: unknown;
  [key: string]: unknown;
}): boolean {
  return (
    Boolean(input.id?.trim()) &&
    input.html === undefined &&
    input.prepareHtmlUpload === undefined &&
    input.htmlUploadId === undefined &&
    PLACEMENT_KEYS.some((key) => input[key] !== undefined)
  );
}

export const PublishDocumentInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    projectId: z.string().min(1),
    ...documentWikiFields,
    folder: z.string().trim().min(1).optional(),
    topic: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Topic label in the project Library (preferred alias for folder)'),
    title: z.string().trim().min(1),
    kind: DocumentKindSchema.optional(),
    summary: z.string().trim().min(1),
    takeaway: z.string().trim().min(1),
    certainty: CertaintySchema.optional(),
    html: z.string().min(1),
    sourceFileIds: z.array(z.string().min(1)).optional(),
    relatedItemIds: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'Optional task/item IDs in the same project to link to this report atomically (Pharos also auto-links HTML data-item-id citations, requestId source tasks, and an agent’s single active claimed task)',
      ),
    pinned: z.boolean().optional(),
    fieldValues: DocumentFieldValuesInputSchema.optional().describe(
      'Optional map of fill-in field values keyed by data-field name to prefill or update',
    ),
    agent: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe('Optional agent name stamped as updatedBy on fieldValues (defaults to "agent")'),
    requestId: z
      .string()
      .min(1)
      .optional()
      .describe('Optional open report request ID to mark fulfilled upon publishing'),
  })
  .refine((v) => Boolean(v.topic || v.folder), {
    message: 'Provide topic (or folder) for the report.',
  });
export type PublishDocumentInput = z.infer<typeof PublishDocumentInputSchema>;

export const PrepareHtmlUploadInputSchema = z.object({
  byteLength: z
    .number()
    .int()
    .positive()
    .max(MAX_REPORT_HTML_BYTES)
    .describe(
      'Exact UTF-8 byte length of the local HTML file to upload (1 to 1,500,000 bytes)',
    ),
  sha256: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{64}$/, 'sha256 must be a 64-character hex SHA-256 digest')
    .describe('Lowercase or uppercase 64-character hex SHA-256 digest of the local HTML file'),
});
export type PrepareHtmlUploadInput = z.infer<typeof PrepareHtmlUploadInputSchema>;

/**
 * MCP-facing schema for `publish_document` supporting three mutually exclusive modes:
 * 1. Inline publish (`html` + metadata) — default for compact reports
 * 2. Prepare staged HTML upload (`projectId`, optional `id`, `prepareHtmlUpload: { byteLength, sha256 }`)
 * 3. Finalize staged HTML upload (`htmlUploadId` + metadata, omitting `html`)
 *
 * Keeps `PublishDocumentInputSchema` strict so storage adapters always receive materialized HTML.
 */
export const PublishDocumentMcpInputSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    projectId: z.string().min(1),
    ...documentWikiFields,
    folder: z.string().trim().min(1).optional(),
    topic: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Topic label in the project Library (preferred alias for folder)'),
    title: z.string().trim().min(1).optional(),
    kind: DocumentKindSchema.optional(),
    summary: z.string().trim().min(1).optional(),
    takeaway: z.string().trim().min(1).optional(),
    certainty: CertaintySchema.optional(),
    html: z
      .string()
      .min(1)
      .optional()
      .describe('Inline self-contained HTML report (omit when using prepareHtmlUpload or htmlUploadId)'),
    prepareHtmlUpload: PrepareHtmlUploadInputSchema.optional().describe(
      'Mode 2 (large HTML reports / Impulse embeds): request a 5-minute single-use signed HTTP PUT URL for a local HTML file without passing HTML through MCP',
    ),
    htmlUploadId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(
        'Mode 3 (finalize staged HTML upload): publish the HTML bytes previously uploaded via the signed htmlUploadUrl returned by prepareHtmlUpload',
      ),
    sourceFileIds: z.array(z.string().min(1)).optional(),
    relatedItemIds: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'Optional task/item IDs in the same project to link to this report atomically (Pharos also auto-links HTML data-item-id citations, requestId source tasks, and an agent’s single active claimed task)',
      ),
    pinned: z.boolean().optional(),
    fieldValues: DocumentFieldValuesInputSchema.optional().describe(
      'Optional map of fill-in field values keyed by data-field name to prefill or update',
    ),
    agent: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe('Optional agent name stamped as updatedBy on fieldValues (defaults to "agent")'),
    requestId: z
      .string()
      .min(1)
      .optional()
      .describe('Optional open report request ID to mark fulfilled upon publishing'),
  })
  .superRefine((val, ctx) => {
    const hasInline = val.html !== undefined;
    const hasPrepare = val.prepareHtmlUpload !== undefined;
    const hasFinalize = val.htmlUploadId !== undefined;
    const modeCount = Number(hasInline) + Number(hasPrepare) + Number(hasFinalize);

    if (isPlacementOnlyPublish(val)) {
      const contentFields = CONTENT_KEYS.filter((key) => val[key] !== undefined);
      if (contentFields.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Without html, only topic, parentDocumentId, sortOrder and supersededBy can change. Remove ${contentFields.join(', ')}, or send the full html.`,
          path: [contentFields[0]!],
        });
      }
      return;
    }

    if (modeCount === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Provide exactly one of html (inline), prepareHtmlUpload (stage), or htmlUploadId (finalize). Without html, an existing report id plus topic, parentDocumentId, sortOrder or supersededBy only moves that report.',
        path: ['html'],
      });
      return;
    }
    if (modeCount > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'html, prepareHtmlUpload, and htmlUploadId are mutually exclusive.',
      });
      return;
    }

    if (hasPrepare) {
      const unexpectedFields = (
        [
          'folder',
          'topic',
          'parentDocumentId',
          'sortOrder',
          'supersededBy',
          'title',
          'kind',
          'summary',
          'takeaway',
          'certainty',
          'sourceFileIds',
          'relatedItemIds',
          'pinned',
          'fieldValues',
          'agent',
          'requestId',
        ] as const
      ).filter((key) => val[key] !== undefined);
      if (unexpectedFields.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Do not send publish metadata (${unexpectedFields.join(', ')}) during prepareHtmlUpload; send those fields on the finalize call with htmlUploadId.`,
          path: [unexpectedFields[0]!],
        });
      }
      return;
    }

    if (!val.topic && !val.folder) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide topic (or folder) for the report.',
        path: ['topic'],
      });
    }
    if (!val.title) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide title for the report.',
        path: ['title'],
      });
    }
    if (!val.summary) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide summary for the report.',
        path: ['summary'],
      });
    }
    if (!val.takeaway) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide takeaway for the report.',
        path: ['takeaway'],
      });
    }
  });
export type PublishDocumentMcpInput = z.infer<typeof PublishDocumentMcpInputSchema>;

export const AttachFileInputSchema = z.object({
  id: z.string().min(1).optional(),
  projectId: z.string().min(1),
  name: z.string().trim().min(1),
  folder: z.string().trim().min(1).optional(),
  topic: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Topic label in the project Library (preferred alias for folder)'),
  fileType: FileTypeSchema.optional(),
  mimeType: z.string().min(1).optional(),
  locationType: FileLocationTypeSchema.optional().describe(
    'Where the real file lives: "attached", "local", "cloud", "remote", or "web"',
  ),
  location: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      'Real file path or http(s) URL (local path, cloud link, remote host:/path, or web page); optional frozen copy can also be stored via sourcePath/contentBase64/contentText',
    ),
  certainty: CertaintySchema.optional(),
  summary: z.string().trim().min(1),
  sourcePath: z
    .string()
    .min(1)
    .optional()
    .describe('Absolute local path to copy into ~/.pharos-v2/files/'),
  contentBase64: z.string().optional().describe('Base64-encoded file bytes to store locally'),
  contentText: z.string().optional().describe('UTF-8 text content to store locally'),
  sizeLabel: z.string().optional(),
  previewSections: z.array(FilePreviewSectionSchema).optional(),
  linkDocumentId: z.string().min(1).optional(),
  linkItemId: z.string().min(1).optional(),
});
export type AttachFileInput = z.infer<typeof AttachFileInputSchema>;

export const AskDecisionInputSchema = z.object({
  id: z.string().min(1).optional(),
  projectId: z.string().min(1),
  documentId: z.string().min(1).nullable().optional(),
  stageId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1),
  context: z.string().trim().min(1),
  options: z.array(DecisionOptionSchema).min(2),
  sourceFileIds: z.array(z.string().min(1)).optional(),
  dueDate: z.string().optional(),
  status: DecisionStatusSchema.optional(),
  chosenOptionId: z.string().min(1).optional(),
  decidedBy: DecisionActorSchema.optional(),
  ownerNote: z.string().max(2000).optional(),
});
export type AskDecisionInput = z.infer<typeof AskDecisionInputSchema>;

// ── Local Zero-PII Observational Friction Ledger (HTTP-only, never MCP) ─────

export const FRICTION_EVENT_KINDS = [
  'quick_back',
  'findbox_open',
  'findbox_copy',
  'findbox_abandon',
  'report_bounce',
  'checkin_complete',
] as const;
export const FrictionEventKindSchema = z.enum(FRICTION_EVENT_KINDS);
export type FrictionEventKind = z.infer<typeof FrictionEventKindSchema>;

export const FRICTION_ROUTE_KINDS = [
  'portfolio',
  'inbox',
  'project',
  'library',
  'report',
  'guides',
  'settings',
  'other',
] as const;
export const FrictionRouteKindSchema = z.enum(FRICTION_ROUTE_KINDS);
export type FrictionRouteKind = z.infer<typeof FrictionRouteKindSchema>;

/**
 * Strictly bounded zero-PII UI friction event. `.strict()` rejects any extra keys
 * (queries, titles, project/doc IDs, keystrokes, URLs, or prose).
 */
export const FrictionEventInputSchema = z
  .object({
    kind: FrictionEventKindSchema,
    routeKind: FrictionRouteKindSchema,
    fromRouteKind: FrictionRouteKindSchema.optional(),
    durationMs: z.number().int().min(0).max(3_600_000).optional(),
  })
  .strict();
export type FrictionEventInput = z.infer<typeof FrictionEventInputSchema>;

export const FrictionEventRecordSchema = z.object({
  id: z.number().int().positive(),
  kind: FrictionEventKindSchema,
  routeKind: FrictionRouteKindSchema,
  fromRouteKind: FrictionRouteKindSchema.optional(),
  durationMs: z.number().int().min(0).optional(),
  createdAt: z.string().min(1),
});
export type FrictionEventRecord = z.infer<typeof FrictionEventRecordSchema>;

export const FrictionDayBucketSchema = z.object({
  date: z.string().min(10),
  total: z.number().int().min(0),
  quickBacks: z.number().int().min(0),
  reportBounces: z.number().int().min(0),
  findboxOpens: z.number().int().min(0),
  findboxCopies: z.number().int().min(0),
  findboxAbandons: z.number().int().min(0),
  checkins: z.number().int().min(0),
});
export type FrictionDayBucket = z.infer<typeof FrictionDayBucketSchema>;

export const FrictionSummarySchema = z.object({
  windowDays: z.number().int().min(1).max(30),
  generatedAt: z.string().min(1),
  totalEvents: z.number().int().min(0),
  countsByKind: z.record(FrictionEventKindSchema, z.number().int().min(0)),
  medianCheckinMs: z.number().int().min(0).nullable(),
  findboxAbandonRate: z.number().min(0).max(1).nullable(),
  byDay: z.array(FrictionDayBucketSchema),
});
export type FrictionSummary = z.infer<typeof FrictionSummarySchema>;
