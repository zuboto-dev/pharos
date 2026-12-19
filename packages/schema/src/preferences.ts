import { z } from 'zod';

/** Persistent workspace UI theme preference. */
export const UiThemeSchema = z.enum(['light', 'dark']);
export type UiTheme = z.infer<typeof UiThemeSchema>;

/** Corner placement for in-app live alert toasts. */
export const AlertPositionSchema = z.enum([
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
]);
export type AlertPositionPreference = z.infer<typeof AlertPositionSchema>;

/** Enabled toggles for optional built-in UI plugins. */
export const PluginPreferencesSchema = z
  .object({
    bookmarks: z.boolean(),
    calendar: z.boolean(),
  })
  .strict();
export type PluginPreferences = z.infer<typeof PluginPreferencesSchema>;

/** Workspace-level UI preferences persisted in SQLite and synced via SSE across browsers/devices. */
export const UiPreferencesSchema = z
  .object({
    theme: UiThemeSchema,
    hideSamples: z.boolean().nullable(),
    screenAlertsEnabled: z.boolean(),
    alertPosition: AlertPositionSchema,
    sidebarPinned: z.boolean(),
    plugins: PluginPreferencesSchema,
  })
  .strict();
export type UiPreferences = z.infer<typeof UiPreferencesSchema>;

/** Partial-merge patch input so concurrent preference updates across tabs/devices never clobber each other. */
export const UpdateUiPreferencesInputSchema = z
  .object({
    theme: UiThemeSchema.optional(),
    hideSamples: z.boolean().nullable().optional(),
    screenAlertsEnabled: z.boolean().optional(),
    alertPosition: AlertPositionSchema.optional(),
    sidebarPinned: z.boolean().optional(),
    plugins: z
      .object({
        bookmarks: z.boolean().optional(),
        calendar: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type UpdateUiPreferencesInput = z.infer<typeof UpdateUiPreferencesInputSchema>;

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  theme: 'light',
  hideSamples: null,
  screenAlertsEnabled: true,
  alertPosition: 'bottom-left',
  sidebarPinned: true,
  plugins: {
    bookmarks: true,
    calendar: false,
  },
};

export function mergeUiPreferences(
  base: UiPreferences,
  patch: UpdateUiPreferencesInput,
): UiPreferences {
  return {
    theme: patch.theme ?? base.theme,
    hideSamples: patch.hideSamples !== undefined ? patch.hideSamples : base.hideSamples,
    screenAlertsEnabled: patch.screenAlertsEnabled ?? base.screenAlertsEnabled,
    alertPosition: patch.alertPosition ?? base.alertPosition,
    sidebarPinned: patch.sidebarPinned ?? base.sidebarPinned,
    plugins: {
      bookmarks: patch.plugins?.bookmarks ?? base.plugins.bookmarks,
      calendar: patch.plugins?.calendar ?? base.plugins.calendar,
    },
  };
}

/** Deep-merges two partial preference patches while preserving explicit `hideSamples: null`. */
export function mergeUiPreferencePatches(
  base: UpdateUiPreferencesInput,
  next: UpdateUiPreferencesInput,
): UpdateUiPreferencesInput {
  const mergedPlugins =
    base.plugins || next.plugins
      ? {
          ...(base.plugins ?? {}),
          ...(next.plugins ?? {}),
        }
      : undefined;
  return {
    ...base,
    ...next,
    ...(mergedPlugins ? { plugins: mergedPlugins } : {}),
  };
}

/**
 * Resilient field-by-field recovery for stored preference rows.
 * Ignores unknown future keys and falls back to defaults only for invalid or missing fields
 * so upgrades, downgrades, or partially damaged rows never discard valid sibling settings.
 */
export function recoverStoredUiPreferences(raw: unknown): {
  preferences: UiPreferences;
  hadValidField: boolean;
} {
  const base = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { preferences: base, hadValidField: false };
  }
  const obj = raw as Record<string, unknown>;
  let hadValidField = false;

  const theme = UiThemeSchema.safeParse(obj.theme);
  if (theme.success) {
    base.theme = theme.data;
    hadValidField = true;
  }

  if (obj.hideSamples === null || typeof obj.hideSamples === 'boolean') {
    base.hideSamples = obj.hideSamples;
    hadValidField = true;
  }

  if (typeof obj.screenAlertsEnabled === 'boolean') {
    base.screenAlertsEnabled = obj.screenAlertsEnabled;
    hadValidField = true;
  }

  const alertPosition = AlertPositionSchema.safeParse(obj.alertPosition);
  if (alertPosition.success) {
    base.alertPosition = alertPosition.data;
    hadValidField = true;
  }

  if (typeof obj.sidebarPinned === 'boolean') {
    base.sidebarPinned = obj.sidebarPinned;
    hadValidField = true;
  }

  if (obj.plugins && typeof obj.plugins === 'object' && !Array.isArray(obj.plugins)) {
    const plugins = obj.plugins as Record<string, unknown>;
    if (typeof plugins.bookmarks === 'boolean') {
      base.plugins.bookmarks = plugins.bookmarks;
      hadValidField = true;
    }
    if (typeof plugins.calendar === 'boolean') {
      base.plugins.calendar = plugins.calendar;
      hadValidField = true;
    }
  }

  return { preferences: base, hadValidField };
}
