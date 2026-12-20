import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UI_PREFERENCES,
  DEFAULT_WORKSPACE_REVIEW_MODE,
  UiPreferencesSchema,
  UpdateUiPreferencesInputSchema,
  UpdateWorkspaceReviewModeInputSchema,
  UpsertProgressInputSchema,
  WorkspaceReviewModeSchema,
  parseStoredWorkspaceReviewMode,
  recoverWorkspaceReviewMode,
} from './index.js';

describe('workspace review mode schema', () => {
  it('offers exactly strict and solo, with strict as the default', () => {
    expect(WorkspaceReviewModeSchema.options).toEqual(['strict', 'solo']);
    expect(DEFAULT_WORKSPACE_REVIEW_MODE).toBe('strict');
  });

  it('accepts only an exact { reviewMode } owner write', () => {
    expect(UpdateWorkspaceReviewModeInputSchema.parse({ reviewMode: 'solo' })).toEqual({
      reviewMode: 'solo',
    });
    expect(UpdateWorkspaceReviewModeInputSchema.parse({ reviewMode: 'strict' })).toEqual({
      reviewMode: 'strict',
    });
    for (const bad of [
      {},
      { reviewMode: 'Solo' },
      { reviewMode: ' solo ' },
      { reviewMode: 'open' },
      { reviewMode: null },
      { reviewMode: true },
      { reviewMode: 'solo', theme: 'dark' },
      { mode: 'solo' },
      'solo',
      null,
    ]) {
      expect(UpdateWorkspaceReviewModeInputSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('recovers every missing, damaged, or unknown stored value as strict', () => {
    expect(parseStoredWorkspaceReviewMode({ reviewMode: 'solo' })).toBe('solo');
    expect(parseStoredWorkspaceReviewMode({ reviewMode: 'strict' })).toBe('strict');
    // Unknown sibling keys from a newer version do not hide a valid stored choice
    expect(parseStoredWorkspaceReviewMode({ reviewMode: 'solo', future: 1 })).toBe('solo');
    for (const bad of [
      undefined,
      null,
      'solo',
      ['solo'],
      {},
      { reviewMode: 'SOLO' },
      { reviewMode: 'relaxed' },
      { reviewMode: 1 },
      { reviewMode: ['solo'] },
      { mode: 'solo' },
    ]) {
      expect(parseStoredWorkspaceReviewMode(bad)).toBeNull();
      expect(recoverWorkspaceReviewMode(bad)).toBe('strict');
    }
  });

  it('stays out of UI preferences, so a preference patch can never carry the policy', () => {
    expect(Object.keys(DEFAULT_UI_PREFERENCES)).not.toContain('reviewMode');
    expect(Object.keys(UiPreferencesSchema.shape)).not.toContain('reviewMode');
    expect(UpdateUiPreferencesInputSchema.safeParse({ reviewMode: 'solo' }).success).toBe(false);
    expect(
      UpdateUiPreferencesInputSchema.safeParse({ theme: 'dark', reviewMode: 'solo' }).success,
    ).toBe(false);
  });

  it('gives agents no upsert_progress field that names the workspace review mode', () => {
    const topLevel = Object.keys(UpsertProgressInputSchema.shape);
    expect(topLevel).not.toContain('reviewMode');
    expect(topLevel).not.toContain('workspaceReviewMode');
    const parsed = UpsertProgressInputSchema.safeParse({
      project: { id: 'prj_x', reviewMode: 'solo', workspaceReviewMode: 'solo' },
      reviewMode: 'solo',
      workspaceReviewMode: 'solo',
    });
    // Whether unknown keys are dropped or refused, they never survive parsing
    if (parsed.success) {
      expect(JSON.stringify(parsed.data)).not.toMatch(/reviewMode/i);
    }
  });
});
