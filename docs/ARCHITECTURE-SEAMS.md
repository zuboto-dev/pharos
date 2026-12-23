# Pharos Architecture Extension Seams

Pharos ships as a single local-first Node.js server backed by SQLite, while exposing three narrow extension seams in `@pharos/server` and `@pharos/schema`. Custom deployments (self-hosted reverse proxies, embedded integrations, or multi-tenant cloud backends backed by PostgreSQL and object storage) can reuse the HTTP API, live SSE hub, sandboxed report viewer, and 8-tool Streamable HTTP MCP server without duplicating protocol logic or importing `node:sqlite`.

---

## Package Entrypoints

| Import Path                 | Purpose                                                                                                                                             | Loads `node:sqlite`? |
| :-------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------- |
| `@pharos/server`            | Storage-agnostic server engine (`createPharosHttpServer`, `createPharosMcpServer`, `SseHub`, `PharosStorePort`, `PharosStoreError`, auth & CSP API) | No                   |
| `@pharos/server/server-api` | Explicit alias for the SQLite-free server engine barrel (`apps/server/src/server-api.ts`)                                                           | No                   |
| `@pharos/server/sqlite`     | Default local SQLite implementation (`PharosStore implements PharosStorePort`, `apps/server/src/db.ts`)                                             | Yes                  |
| `@pharos/schema`            | Shared Zod entity & input schemas, HTML report validator/normalizer/linter, connection helpers, and `buildReportCspHeader`                          | No                   |

---

## Seam 1: Storage Port (`PharosStorePort`)

`createPharosHttpServer`, `createPharosMcpServer`, and `SseHub` depend only on the `PharosStorePort` TypeScript interface (`apps/server/src/store-interface.ts`) rather than the concrete SQLite `PharosStore` class.

### Sync and Async Backends (`MaybePromise<T>`)

Read and write methods on `PharosStorePort` return `MaybePromise<T>` (`T | Promise<T>`), except streaming binary uploads (`writeStoredFileContent`, which returns `Promise<...>`) and `getDataVersion()` (which is synchronous):

- **Synchronous local adapters** (such as the built-in `node:sqlite` `PharosStore`) return plain values directly without breaking existing callers.
- **Asynchronous remote adapters** (such as PostgreSQL + S3/R2 object storage) return `Promise<T>`, and every HTTP route and MCP tool handler awaits the store method cleanly.

`getDataVersion(): number` remains synchronous because `SseHub` reads it in its constructor, on broadcasts, and during lightweight change polling. Non-SQLite adapters can return an in-memory monotonic counter or constant `0` and call `handle.sseHub.broadcast(reason, meta)` whenever external changes arrive (for example from a database pub/sub listener).

### Required Surface

A `PharosStorePort` implementation provides:

- **Reads:** `getWorkspace`, `listProjectsSummary`, `getProjectSnapshot`, `listInbox`, `getDocumentHtml`, `getStoredFileContent`
- **MCP / Shared Mutations:** `upsertProgress` (optional second `context: { grantId? }` carries the Edge-verified grant on `/mcp`), `publishDocument`, `attachFile`, `askDecision`
- **Viewer Mutations:** `addItemComment`, `addDocumentComment`, `addDecisionComment`, `resolveComment`, `createRequest`, `dismissRequest`, `answerDecision`, `deferDecision`, `declineDecision`, `reopenDecision`, `markProjectViewed`, `markDocumentViewed`, `updateDocumentFields`, `togglePinDocument`, `createProject`, `updateProject`, `deleteProject`, `reorderSidebar`, `renameSection`, `deleteSection`, `updateProjectAppearance`, `updateProjectParent`, `updateFileLocation`
- **HTTP-Only Owner Controls:** `renameDocument`, `deleteDocument`, `renameItem`, `deleteItem`, `setArchived`, `renameTopic`
- **Lifecycle & Live Updates:** `close`, `getDataVersion`

### Optional Capabilities & Graceful Degradation

Filesystem- and SQLite-specific capabilities are optional on `PharosStorePort` so hosted backends do not need to emulate local disk layout:

| Optional Member                                             | Behavior When Provided                                                                                                      | Behavior When Omitted                                                                                                                    |
| :---------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `paths?: PharosPaths`                                       | Authenticated `/api/health` surfaces `homeDir`, `dbPath`, `filesDir`, `backupsDir`; agent connections use `paths.homeDir`.  | Local path fields are omitted from `/api/health`; agent connections fall back to in-memory state.                                        |
| `getDocument?(docId)`                                       | `GET /api/documents/:id` hydrates full report HTML and metadata on demand when `/api/workspace` ran in slim mode.           | Falls back to `getDocumentHtml(docId)` + `getWorkspace()` metadata when omitted.                                                         |
| `inspectPublishTarget?(projectIdOrSlug, docId?)` & `publishDocumentWithPrecondition?(input, precondition)` | Implement both together to enable staged HTML uploads (`prepareHtmlUpload` -> signed `PUT /api/report-uploads/:uploadId` -> MCP finalize) with atomic transactional edit-conflict checks (`409`). | Staged HTML upload modes are rejected with `501` / omitted from tool guidance; inline `publish_document` continues to work normally. |
| `getStoredFileDescriptor?(fileId)`                          | `GET /api/files/:id/content` streams bytes without buffering large media and serves HTTP `206` byte ranges cleanly.         | Falls back to buffering `getStoredFileContent(fileId)` for delivery.                                                                     |
| `writeStoredFileContent?(fileId, stream, opts)`             | `PUT /api/files/:id/content` streams raw binary uploads (up to 100 MB) into an already-registered file record.              | `PUT /api/files/:id/content` returns HTTP `501 Not Implemented`.                                                                         |
| `deleteFile?(fileId)`                                       | `DELETE /api/files/:id?confirm=1` permanently deletes a stored file and strips dangling source references (HTTP-only).      | `DELETE /api/files/:id?confirm=1` returns HTTP `501 Not Implemented`.                                                                    |
| `forceReleaseItemClaim?(itemId, opts)`                      | `POST /api/items/:id/release` lets the owner release stale or abandoned agent claims (HTTP-only, never MCP).                | `POST /api/items/:id/release` returns HTTP `501 Not Implemented`.                                                                        |
| `markDocumentUnread?(docId)`                                | `DELETE /api/documents/:id/seen` is the owner's **Mark unread**: clears `lastViewedAt` and `lastViewedRevision` so the report shows the blue unread mark again, and broadcasts `document_read_state_updated` (HTTP-only, never MCP). | `DELETE /api/documents/:id/seen` returns HTTP `501 Not Implemented`; `POST /api/documents/:id/seen` keeps working. |
| `reviewItem?(itemId, rawInput)`                             | `POST /api/items/:id/review` lets the owner confirm/revoke their review or switch `reviewPolicy` (`any` vs `all`) (HTTP-only, never MCP). | `POST /api/items/:id/review` returns HTTP `501 Not Implemented`.                                                                         |
| `getMentionGroups?()` & `saveMentionGroups?(input)`         | `GET` / `PUT /api/settings/mention-groups` persist custom `@group` comment mention targets (side-file `mention-groups.json` in SQLite adapter; HTTP-only, never MCP). | `GET` returns `{ groups: [] }`; `PUT` returns HTTP `501 Not Implemented`.                                                               |
| `updateComment?(commentId, rawInput, actor?)`               | `PATCH /api/comments/:id` lets the owner edit the body or recipient of their own comment on any task, report, or decision (HTTP-only, never MCP). | `PATCH /api/comments/:id` returns HTTP `501 Not Implemented`.                                                                           |
| `upsertProjectDeployments?(projectId, deployments, by?)`    | `PATCH /api/projects/:id/deployments` and `POST /api/projects/:id/deployments/probe` merge deployment stage status/versions.| `PATCH /api/projects/:id/deployments` and `POST /api/projects/:id/deployments/probe` return HTTP `501 Not Implemented`.                  |
| `searchWorkspace?(rawInput)`                                | `GET /api/search` executes cross-project full-text search across projects, tasks, reports, decisions, and files (REST-only). | `GET /api/search` returns HTTP `501 Not Implemented`.                                                                                    |
| `listDocumentRevisions?(docId)`, `getDocumentRevisionHtml?(docId, rev)`, `getDocumentRevisionDiff?(docId, opts)` | `GET /api/documents/:id/revisions`, `GET /reports/:docId/revisions/:revNum`, and `GET /api/documents/:id/diff` serve revision metadata, revision HTML, and structural section diffs (HTTP-only). | Revision and diff routes return HTTP `501 Not Implemented`. |
| `getStorageHealth?()`                                       | Authenticated `/api/health` surfaces `storageBackend`, any returned paths, and `backups` (`backupCount`, `latestBackupAt`). | Falls back to `paths` and `listBackups()` when present; otherwise omits storage-specific fields.                                         |
| `listBackups?()`                                            | Authenticated `/api/health` counts local backup files and reads the newest file's `mtime`.                                  | `backupCount` and `latestBackupAt` are omitted unless supplied by `getStorageHealth()`.                                                  |
| `writeSnapshot?(dest)`                                      | `GET /api/backup` writes a consistent SQLite snapshot and streams it as `application/vnd.sqlite3` (`pharos-backup-*.db`).   | `GET /api/backup` returns HTTP `501 Not Implemented` (recommended for non-SQLite backends using external backups or managed cloud PITR). |
| `readAgentConnection?()` & `recordAgentConnection?(client)` | Implement both together to persist MCP client connection metadata in your backend (e.g., database or cache).                | If either method is omitted, falls back to `<paths.homeDir>/agent-connection.json` when `paths` exists, or server-lifetime memory.       |
| `recordFrictionEvent?(input)` & `getFrictionSummary?(days)` | Persist strictly zero-PII coarse UI navigation friction events (sidecar `<paths.homeDir>/friction.db` in SQLite adapter) for `POST /api/friction` and `GET /api/friction/summary`. | `POST /api/friction` returns `204 No Content` and `GET /api/friction/summary` returns `501 Not Implemented`. Never exposed on MCP. |
| `supportsAtomicMcpDecisionPolicy?: boolean`                 | Declares that `askDecision(input, opts)` atomically enforces `forbidClosingOpenDecision` and `forbidModifyingResolvedDecision` inside a transaction (true on the default SQLite `PharosStore`). | MCP `ask_decision` refuses updates targeting an existing decision by `id` (`501`) while still allowing new decision cards. |
| `revokeSessionNonce?(nonce, expiresAtSec)` & `isSessionNonceRevoked?(nonce, nowSec?)` | Persists signed-out browser session nonces across server restarts until expiry (`revoked_sessions` table in SQLite; HTTP-only, never MCP). | Falls back to bounded in-memory revocation for the lifetime of the server process. |
| `listPasskeys?()`, `getPasskeyByCredentialId?(credentialId)`, `createPasskey?(input)`, `updatePasskeyUsage?(id, signCount, lastUsedAt)`, `renamePasskey?(id, label)`, `deletePasskey?(id)` | Persists FIDO2/WebAuthn owner passkeys (`passkeys` table in SQLite) for `/auth/passkey/*` and `/api/auth/passkeys*` (HTTP-only, never MCP; disabled in `cloudMode`). | Passkey routes return HTTP `404` and `/auth/login` shows Access Key sign-in only. |
| `getUiPreferences?()` & `updateUiPreferences?(rawInput, opts?)` | Persists workspace UI preferences (theme, sample visibility, screen alert toggle & position, plugins, sidebar pin) with monotonic `revision`, generation `epoch`, `writable` capability flag, and optional atomic `ifAbsent` migration in `workspace_settings` (`pharos.db`) for `GET`/`PUT /api/settings/preferences` with live SSE sync (`preferences_updated`; HTTP-only, never MCP). Multi-replica adapters sharing a database must return a shared, stable `epoch` (changed only on restore/generation reset) rather than per-process random values. | `GET` returns defaults with `persisted: false, revision: 0, writable: false`; `PUT` returns HTTP `501 Not Implemented` and clients fall back to browser `localStorage`. Partial read-only adapters implementing only `getUiPreferences()` return `writable: false`, and the web client keeps preference edits browser-local so refresh/reload never overwrites them. |
| `consumeProvenanceNonce?(nonce, expiresAtSec, nowSec)` | Atomically records a verified Pharos Cloud Edge provenance nonce for `POST /mcp` (`provenance_nonces` table in `pharos.db`, kept until `timestamp + 75` s and pruned when expired) and returns `false` for a replay, across server restarts. Required only when `PHAROS_PROVENANCE_KEY_ID` / `PHAROS_PROVENANCE_SECRET` are set; verified requests then pass `upsertProgress(input, { grantId })` so the adapter can bind review independence to the Edge grant (a grant that claimed or last changed a task cannot `confirmReview` it, under any agent name). | Provenance stays inactive when neither variable is set (local mode). With provenance configured and this method missing, `createPharosHttpServer` throws at startup (fail closed); adapters that ignore the `upsertProgress` `context` argument keep name-based review checks only. |
| `getWorkspaceReviewMode?()` & `setWorkspaceReviewMode?(mode)` | Persists the owner's workspace review policy (`strict` or `solo`) in `workspace_settings` (`pharos.db`) for `GET`/`PUT /api/settings/review-mode` (HTTP-only, never MCP; `PUT` also requires the `X-Pharos-UI: 1` header that only Pharos Settings sends) with live SSE sync (`review_mode_updated`). MCP `list_projects` surfaces the stored mode as read-only `workspaceReviewMode`, and the adapter's `upsertProgress` must apply it: `strict` requires at least one independent agent/peer reviewer on new action tasks, `solo` also accepts `reviewers: ["owner"]`. Missing, unknown, or damaged stored values must read as `strict`. | `GET` returns `reviewMode: "strict"` with `writable: false` and `updatedAt: null`; `PUT` returns HTTP `501 Not Implemented`; MCP `list_projects` reports `workspaceReviewMode: "strict"` and `upsertProgress` enforces `strict`. Partial read-only adapters implementing only `getWorkspaceReviewMode()` surface their stored mode with `writable: false`, and `PUT` still returns `501`. |
| `updateDocumentPlacement?(rawInput)` | MCP `publish_document` with an `id` and no HTML changes only the topic, parent, order and `supersededBy` of an existing report; content, revision, dates, comments, form answers and owner read state stay as they are. | MCP returns `501`; agents send the full HTML instead. |
| `resolveTidySuggestions?(rawInput)` | `POST /api/tidy-suggestions` (HTTP-only, never MCP; requires the `X-Pharos-UI: 1` header) lets the owner approve, keep or undo agents' suggestions to archive reports or dismiss open decision cards, in one transaction. The adapter must also store `suggestTidy` inside `upsertProgress` and return open ones as `tidySuggestions` from `getWorkspace` (`tidy_suggestions` table in SQLite). | The route returns `501` and MCP refuses `suggestTidy` with `501`; the Inbox shows no suggestions. |

### Validation & Error Mapping Contract

`createPharosHttpServer` maps errors thrown by a `PharosStorePort` implementation as follows:

- `PharosStoreError(message, statusCode)` → JSON `{ "error": message }` with HTTP `statusCode` (`400`, `404`, `409`, `428`, etc.); in `cloudMode`, `5xx` messages are redacted to `"Internal server error"`.
- `ZodError` (from validating payloads with `@pharos/schema` `*InputSchema.parse(...)`) → JSON `{ "error": "Validation failed", "issues": [...] }` with HTTP `400`.
- Any other thrown error → JSON `{ "error": message }` with HTTP `500` (redacted to `"Internal server error"` in `cloudMode`).

Inside MCP tool handlers, thrown errors are caught and returned as structured MCP tool error results (`isError: true`); in `cloudMode`, unexpected errors and `5xx` `PharosStoreError` instances are redacted to `"Internal server error"`.

### Embedding Example

```ts
import {
  createPharosHttpServer,
  PharosStoreError,
  type PharosStorePort,
} from '@pharos/server/server-api';

const store: PharosStorePort = createMyCustomStore();

const handle = createPharosHttpServer({
  store,
  reportFrameAncestors: ['https://app.example.com'],
  authenticate: async (req, ctx) => verifySessionOrApiKey(req, ctx),
});

const { url } = await handle.listen(4310, '127.0.0.1');
console.log(`Pharos server engine listening at ${url}`);
```

---

## Seam 2: Authentication (`PharosAuthHook` & `PHAROS_AUTH_TOKEN`)

Pharos supports two authentication layers in `createPharosHttpServer`:

### 1. Built-In Shared Secrets (`PHAROS_AUTH_TOKEN` + `PHAROS_MCP_AUTH_TOKEN` + `PHAROS_AUTH_SCOPE`)

For self-hosted and hosted deployments using the default CLI (`apps/server/src/index.ts`):

- `PHAROS_AUTH_TOKEN`: enables constant-time SHA-256 token verification (`constantTimeTokenEquals`) for owner UI/API/report routes (and `/mcp` when `PHAROS_MCP_AUTH_TOKEN` is unset).
- `PHAROS_MCP_AUTH_TOKEN`: optional distinct Bearer secret exclusively for `/mcp`. Rejected with HTTP `403` on owner UI and REST routes (and `/api/health` remains redacted). Required alongside `PHAROS_AUTH_TOKEN` with `PHAROS_AUTH_SCOPE=all` whenever built-in token auth is used in `PHAROS_CLOUD_MODE=1`.
- `PHAROS_AUTH_SCOPE=all` _(default)_: protects `/mcp` (`Authorization: Bearer <token>` only — Basic and cookies are rejected on `/mcp`) plus UI, `/api/*`, and `/reports/*` (`Bearer`, legacy HTTP Basic, or built-in Swiss `/auth/login` + 30-day `HttpOnly` HMAC cookie + optional WebAuthn passkeys when not in `cloudMode`).
- `PHAROS_TRUST_PROXY=1`: optional opt-in when running behind a trusted reverse proxy so `/auth/login` and `/auth/passkey/*` rate limiting buckets by `X-Forwarded-For` client IP instead of the proxy socket address.
- `PHAROS_WEBAUTHN_RP_ID` / `PHAROS_WEBAUTHN_ORIGIN`: optional explicit WebAuthn RP ID / origin overrides (defaulting to the validated `Host` and trusted protocol; raw IP hosts are rejected per WebAuthn rules).
- `PHAROS_AUTH_SCOPE=mcp`: protects `/mcp` (`Bearer`) only, allowing an upstream SSO reverse proxy to handle browser routes.

### 2. Custom Auth Hook (`PharosAuthHook`)

Pass `authenticate` to `createPharosHttpServer` to integrate custom identity providers, session cookies, JWTs, or per-tenant API keys:

```ts
export interface PharosAuthContext {
  pathname: string;
  method: string;
  isMcp: boolean;
  isHealth: boolean;
}

export type PharosActorRole = 'owner' | 'mcp';

export type PharosAuthDecision = boolean | { authorized: boolean; actorRole?: PharosActorRole };

export type PharosAuthHook = (
  req: IncomingMessage,
  ctx: PharosAuthContext,
) => PharosAuthDecision | Promise<PharosAuthDecision>;
```

When `authenticate` is supplied, it overrides built-in `authToken` checks for every route except liveness probes (`/api/health`, which always returns redacted HTTP 200 when unauthenticated or when `actorRole` is `'mcp'`) and pre-authorized short-lived HMAC-signed grants (`GET /api/files/:id/content?mt=...`, `PUT /api/files/:id/content?ut=...`, and `PUT /api/report-uploads/:uploadId?ut=...`). Returning `{ authorized: true, actorRole: 'mcp' }` strictly limits the caller to `/mcp` and yields HTTP `403` on all owner UI/REST routes; unrecognized `actorRole` values fail closed with `401`. Returning `false` yields:

- HTTP `401` JSON-RPC error (`-32001`) with `WWW-Authenticate: Bearer realm="Pharos MCP"` on `/mcp`.
- HTTP `401` JSON `{ "error": "Unauthorized" }` on `/api/*` and plain text `Unauthorized` on UI/report routes with `WWW-Authenticate: Basic realm="Pharos", charset="UTF-8"`.

### `/api/health` Liveness & Redaction Contract

`GET /api/health` always responds with HTTP `200` so container health checks and uptime probes succeed without credentials:

- **Unauthenticated callers** (or when a custom `authenticate` hook throws) receive only non-sensitive liveness metadata: `ok`, `version`, optional `commitSha` / `envLabel`, `authRequired`, optional `authScope`, `mcpEndpoint`, and `toolCount`.
- **Authenticated callers** additionally receive storage metadata (`storageBackend`, optional local paths and backup counts), `tools`, and `sseClients`.

---

## Seam 3: Report Embedding & CSP (`buildReportCspHeader` & `PHAROS_REPORT_FRAME_ANCESTORS`)

Visual reports served from `/reports/:docId` are isolated with a strict Content Security Policy:

```text
default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src data:; sandbox allow-scripts; form-action 'none'; frame-ancestors 'self' http://localhost:* http://127.0.0.1:*;
```
*(When serving reports over HTTP, the exact validated server `mediaOrigin` is also added to `img-src` and `media-src` so opaque sandboxed frames can load same-server signed media, posters, and WebVTT tracks without relaxing `sandbox allow-scripts`; the app HTML shell additionally sends `Content-Security-Policy: frame-src 'self'` to block external iframe navigation.)*

When the web UI and report sandbox are served from distinct origins (for example a dedicated report origin for stronger iframe isolation), extend `frame-ancestors` explicitly:

- **CLI / Environment:** set `PHAROS_REPORT_FRAME_ANCESTORS` to a space- or comma-separated list of origins (e.g., `https://app.example.com,https://preview.example.com:8443`).
- **Programmatic:** pass `reportFrameAncestors: ['https://app.example.com']` to `createPharosHttpServer`, or call `buildReportCspHeader(origins)` directly from `@pharos/schema` or `@pharos/server`.
- **Distributed staged HTML uploads (`ReportUploadStore`):** single-node servers default to `LocalReportUploadStore` (ephemeral temp files + bounded memory). Multi-instance cloud deployments can pass a shared `reportUploadStore` to `createPharosHttpServer` so `prepareHtmlUpload`, `PUT /api/report-uploads/:uploadId`, and MCP finalization share staging state across replicas without adding database tables.

### Origin Validation Rules

`buildReportCspHeader` validates every entry strictly and throws at startup if any origin is malformed:

- Only explicit `http://` or `https://` `scheme://host[:port]` origins are accepted (including bracketed IPv6 literals).
- Wildcards (`*`), paths (`/app`), query strings, non-HTTP schemes (`javascript:`), CSP delimiter characters (`;`), and ports outside `1–65535` are rejected.
- Trailing slashes are stripped and duplicate origins are deduplicated automatically.

---

## Invariants Preserved Across All Adapters

Regardless of which storage backend, auth hook, or CSP origins you configure:

1. **Fixed 8-tool MCP surface:** `list_projects`, `project_snapshot`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`, and `read_document` (zero `.default(...)` on published MCP input schemas).
2. **Owner read-state privacy:** `lastViewedAt`, `previousLastViewedAt`, `lastViewedRevision`, and `previousLastViewedRevision` are stripped from all MCP tool responses (`OWNER_READ_STATE_KEYS`).
3. **Owner-only destructive & coordination controls:** renaming, archiving, force-releasing stale claims (`POST /api/items/:id/release`), and deleting reports, tasks, or files remain HTTP-only routes (`DELETE` requires `?confirm=1`) and are never exposed as MCP tools.
4. **Report safety:** the MCP `publish_document` handler validates every submitted report with `validateVisualReportHtml` before calling the store, and `GET /reports/:docId` normalizes via `normalizeVisualReportHtml`, wraps with `withPharosFrameStyle`, and sends `buildReportCspHeader` regardless of storage backend (custom adapters that also accept out-of-band report writes should run `validateVisualReportHtml` in `publishDocument` as well).
