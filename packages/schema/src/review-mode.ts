import { z } from 'zod';

/**
 * Workspace-level review governance policy for action tasks.
 *
 * - `strict` (default): every action task needs at least one independent agent/peer reviewer
 *   besides `"owner"`.
 * - `solo`: a single-assistant workspace; action tasks may list `"owner"` as the only reviewer.
 *   The owner still confirms in the Pharos UI before a task can move to `done`.
 *
 * This is an owner-only setting stored apart from `UiPreferences` on purpose: it is never part
 * of the UI preference patch, so browser-local preference migration (`?ifAbsent=1`) and agents
 * can never change it.
 */
export const WorkspaceReviewModeSchema = z.enum(['strict', 'solo']);
export type WorkspaceReviewMode = z.infer<typeof WorkspaceReviewModeSchema>;

export const DEFAULT_WORKSPACE_REVIEW_MODE: WorkspaceReviewMode = 'strict';

/** Owner write input for `PUT /api/settings/review-mode` (HTTP-only, never MCP). */
export const UpdateWorkspaceReviewModeInputSchema = z
  .object({ reviewMode: WorkspaceReviewModeSchema })
  .strict();
export type UpdateWorkspaceReviewModeInput = z.infer<typeof UpdateWorkspaceReviewModeInputSchema>;

/**
 * Reads a stored review-mode value (`{ "reviewMode": "strict" | "solo" }`).
 * Returns `null` for anything else so callers fall back to `strict`: a missing, damaged,
 * or unknown value must never loosen the policy.
 */
export function parseStoredWorkspaceReviewMode(raw: unknown): WorkspaceReviewMode | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const parsed = WorkspaceReviewModeSchema.safeParse((raw as Record<string, unknown>).reviewMode);
  return parsed.success ? parsed.data : null;
}

/** Fail-closed recovery: any missing, damaged, or unknown stored value is `strict`. */
export function recoverWorkspaceReviewMode(raw: unknown): WorkspaceReviewMode {
  return parseStoredWorkspaceReviewMode(raw) ?? DEFAULT_WORKSPACE_REVIEW_MODE;
}
