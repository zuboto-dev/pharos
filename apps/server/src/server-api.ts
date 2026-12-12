/**
 * Storage-agnostic Pharos server engine barrel.
 *
 * Intentionally avoids importing `./db.js` or `node:sqlite` so custom storage
 * adapters (such as Postgres + object storage) can embed the HTTP, SSE, and
 * 7-tool MCP server engine without pulling in the local SQLite backend.
 */
export { buildReportCspHeader, REPORT_CSP_HEADER, REPORT_CSP_META } from '@pharos/schema';
export {
  initializeClientName,
  readAgentConnection,
  recordAgentConnection,
  type AgentConnection,
} from './agent-connection.js';
export {
  constantTimeTokenEquals,
  extractBasicPassword,
  extractBearerToken,
  isLoopbackHost,
  normalizeCommitSha,
  normalizeEnvLabel,
  parseAuthScope,
  parseReportFrameAncestors,
  verifyTokenAuth,
  type PharosAuthContext,
  type PharosAuthHook,
  type PharosAuthScope,
} from './auth.js';
export { SseHub, type WorkspaceEventPayload } from './events.js';
export {
  backupFileName,
  createPharosHttpServer,
  type PharosHttpServerHandle,
  type PharosServerOptions,
} from './http.js';
export {
  createPharosMcpServer,
  OWNER_READ_STATE_KEYS,
  PHAROS_MCP_INSTRUCTIONS,
  type MutationNotifier,
} from './mcp.js';
export type { PharosPaths } from './paths.js';
export {
  PharosStoreError,
  type BackupInfo,
  type DeleteDocumentResult,
  type DeleteItemResult,
  type DeleteProjectResult,
  type DeleteSectionResult,
  type InboxDecisionRow,
  type InboxNoteRow,
  type InboxRequestRow,
  type InboxResult,
  type ListInboxOptions,
  type ListProjectsSummaryFilter,
  type MarkDocumentViewedResult,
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
  type SetArchivedResult,
  type StorageHealthSummary,
  type StoredFileContent,
  type UpdateDocumentFieldsResult,
  type UpsertProgressResult,
} from './store-interface.js';
