import { z } from 'zod';

/**
 * Declarative Motion Brief schemas for Pharos HTML reports.
 *
 * Agents embed compact JSON specs inside `<figure data-pharos-motion="brief|walkthrough|compare">`.
 * Pharos validates each block strictly on publish (`validateReportMotions`) with O(1) array-size
 * guards and compiles it deterministically at serve time (`compileReportMotions`) into a calm,
 * interactive, dark-mode-aware Swiss kinetic player using `.pharos-editorial` tokens.
 */

export const MOTION_TYPES = ['brief', 'walkthrough', 'compare'] as const;
export type MotionType = (typeof MOTION_TYPES)[number];

const MOTION_TYPE_SET = new Set<string>(MOTION_TYPES);

export function isMotionType(value: string): value is MotionType {
  return MOTION_TYPE_SET.has(value);
}

export const MOTION_ASPECTS = ['16:9', '4:3', '16:10'] as const;
export type MotionAspect = (typeof MOTION_ASPECTS)[number];

export const MOTION_TONES = ['neutral', 'accent', 'warn', 'danger', 'ok'] as const;
export type MotionTone = (typeof MOTION_TONES)[number];

export const MOTION_SCENE_KINDS = ['statement', 'metrics', 'steps', 'compare', 'quote'] as const;
export type MotionSceneKind = (typeof MOTION_SCENE_KINDS)[number];

export const MOTION_STEP_STATES = ['done', 'active', 'warn', 'pending'] as const;
export type MotionStepState = (typeof MOTION_STEP_STATES)[number];

export const MOTION_LIMITS = {
  minScenes: 2,
  maxScenes: 10,
  maxMetricsPerScene: 4,
  maxStepsPerScene: 5,
  maxCompareItems: 5,
  maxTitleChars: 120,
  maxSubtitleChars: 200,
  maxLabelChars: 44,
  maxHeadlineChars: 120,
  maxBodyChars: 260,
  maxCaptionChars: 180,
  maxMetricValueChars: 28,
  maxMetricLabelChars: 60,
  maxMetricDeltaChars: 40,
  maxStepLabelChars: 80,
  maxStepDetailChars: 140,
  maxCompareTitleChars: 60,
  maxCompareItemChars: 120,
  minDurationSec: 2,
  maxDurationSec: 30,
  maxMotionsPerReport: 12,
} as const;

const SAFE_FILE_ID_RE = /^[A-Za-z0-9_-]{2,80}$/;

const MotionFileIdSchema = z
  .string()
  .trim()
  .regex(SAFE_FILE_ID_RE, 'file ID must contain only letters, numbers, underscores, or hyphens');

const MotionMetricSchema = z.strictObject({
  value: z.string().trim().min(1).max(MOTION_LIMITS.maxMetricValueChars),
  label: z.string().trim().min(1).max(MOTION_LIMITS.maxMetricLabelChars),
  delta: z.string().trim().min(1).max(MOTION_LIMITS.maxMetricDeltaChars).optional(),
  tone: z.enum(MOTION_TONES).optional(),
});

const MotionStepSchema = z.strictObject({
  label: z.string().trim().min(1).max(MOTION_LIMITS.maxStepLabelChars),
  detail: z.string().trim().min(1).max(MOTION_LIMITS.maxStepDetailChars).optional(),
  state: z.enum(MOTION_STEP_STATES).optional(),
});

const MotionCompareSchema = z.strictObject({
  leftTitle: z.string().trim().min(1).max(MOTION_LIMITS.maxCompareTitleChars),
  leftItems: z
    .array(z.string().trim().min(1).max(MOTION_LIMITS.maxCompareItemChars))
    .min(1)
    .max(MOTION_LIMITS.maxCompareItems),
  rightTitle: z.string().trim().min(1).max(MOTION_LIMITS.maxCompareTitleChars),
  rightItems: z
    .array(z.string().trim().min(1).max(MOTION_LIMITS.maxCompareItemChars))
    .min(1)
    .max(MOTION_LIMITS.maxCompareItems),
});

const MotionSceneSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,40}$/, 'scene id must use letters, numbers, underscores, or hyphens')
    .optional(),
  label: z.string().trim().min(1).max(MOTION_LIMITS.maxLabelChars),
  headline: z.string().trim().min(1).max(MOTION_LIMITS.maxHeadlineChars),
  body: z.string().trim().min(1).max(MOTION_LIMITS.maxBodyChars).optional(),
  durationSec: z
    .number()
    .finite()
    .min(MOTION_LIMITS.minDurationSec)
    .max(MOTION_LIMITS.maxDurationSec)
    .optional(),
  tone: z.enum(MOTION_TONES).optional(),
  kind: z.enum(MOTION_SCENE_KINDS).optional(),
  metrics: z.array(MotionMetricSchema).min(1).max(MOTION_LIMITS.maxMetricsPerScene).optional(),
  steps: z.array(MotionStepSchema).min(1).max(MOTION_LIMITS.maxStepsPerScene).optional(),
  compare: MotionCompareSchema.optional(),
  caption: z.string().trim().min(1).max(MOTION_LIMITS.maxCaptionChars).optional(),
  imageFileId: MotionFileIdSchema.optional(),
  imageAlt: z.string().trim().min(1).max(120).optional(),
  fileId: MotionFileIdSchema.optional(),
  fileLabel: z.string().trim().min(1).max(80).optional(),
});

export const MotionSpecSchema = z.strictObject({
  title: z.string().trim().min(1).max(MOTION_LIMITS.maxTitleChars).optional(),
  subtitle: z.string().trim().min(1).max(MOTION_LIMITS.maxSubtitleChars).optional(),
  aspect: z.enum(MOTION_ASPECTS).optional(),
  loop: z.boolean().optional(),
  autoplay: z.boolean().optional(),
  audioFileId: MotionFileIdSchema.optional(),
  posterFileId: MotionFileIdSchema.optional(),
  scenes: z.array(MotionSceneSchema).min(MOTION_LIMITS.minScenes).max(MOTION_LIMITS.maxScenes),
});

export type MotionMetric = z.infer<typeof MotionMetricSchema>;
export type MotionStep = z.infer<typeof MotionStepSchema>;
export type MotionCompare = z.infer<typeof MotionCompareSchema>;
export type MotionScene = z.infer<typeof MotionSceneSchema>;
export type MotionSpec = z.infer<typeof MotionSpecSchema>;

export interface TypedMotionSpec {
  type: MotionType;
  spec: MotionSpec;
}

export type ParseMotionResult =
  | { ok: true; value: TypedMotionSpec }
  | { ok: false; errors: string[] };

function formatZodIssues(err: z.ZodError): string[] {
  const out: string[] = [];
  for (const issue of err.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : 'root';
    out.push(`${path}: ${issue.message}`);
  }
  return out;
}

/**
 * Validates raw JSON against `MotionSpecSchema` with O(1) array-length pre-guards
 * and semantic consistency checks (e.g. `kind: "compare"` requires `compare`, unique scene IDs).
 */
export function parseMotionSpec(type: MotionType, raw: unknown): ParseMotionResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['root: expected a JSON object with a "scenes" array'] };
  }
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.scenes)) {
    if (obj.scenes.length > MOTION_LIMITS.maxScenes) {
      return {
        ok: false,
        errors: [
          `scenes: contains ${obj.scenes.length} scenes (maximum ${MOTION_LIMITS.maxScenes})`,
        ],
      };
    }
    for (let i = 0; i < obj.scenes.length; i++) {
      const sc = obj.scenes[i];
      if (!sc || typeof sc !== 'object' || Array.isArray(sc)) continue;
      const rec = sc as Record<string, unknown>;
      if (Array.isArray(rec.metrics) && rec.metrics.length > MOTION_LIMITS.maxMetricsPerScene) {
        return {
          ok: false,
          errors: [
            `scenes.${i}.metrics: contains ${rec.metrics.length} metrics (maximum ${MOTION_LIMITS.maxMetricsPerScene})`,
          ],
        };
      }
      if (Array.isArray(rec.steps) && rec.steps.length > MOTION_LIMITS.maxStepsPerScene) {
        return {
          ok: false,
          errors: [
            `scenes.${i}.steps: contains ${rec.steps.length} steps (maximum ${MOTION_LIMITS.maxStepsPerScene})`,
          ],
        };
      }
      if (rec.compare && typeof rec.compare === 'object' && !Array.isArray(rec.compare)) {
        const cmp = rec.compare as Record<string, unknown>;
        if (Array.isArray(cmp.leftItems) && cmp.leftItems.length > MOTION_LIMITS.maxCompareItems) {
          return {
            ok: false,
            errors: [
              `scenes.${i}.compare.leftItems: contains ${cmp.leftItems.length} items (maximum ${MOTION_LIMITS.maxCompareItems})`,
            ],
          };
        }
        if (
          Array.isArray(cmp.rightItems) &&
          cmp.rightItems.length > MOTION_LIMITS.maxCompareItems
        ) {
          return {
            ok: false,
            errors: [
              `scenes.${i}.compare.rightItems: contains ${cmp.rightItems.length} items (maximum ${MOTION_LIMITS.maxCompareItems})`,
            ],
          };
        }
      }
    }
  }

  const parsed = MotionSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: formatZodIssues(parsed.error) };
  }

  const spec = parsed.data;
  const semanticErrors: string[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < spec.scenes.length; i++) {
    const sc = spec.scenes[i]!;
    if (sc.id) {
      if (seenIds.has(sc.id)) {
        semanticErrors.push(`scenes.${i}.id: duplicate scene id "${sc.id}"`);
      }
      seenIds.add(sc.id);
    }
    if (sc.kind === 'metrics' && (!sc.metrics || sc.metrics.length === 0)) {
      semanticErrors.push(`scenes.${i}: kind "metrics" requires a non-empty "metrics" array`);
    }
    if (sc.kind === 'steps' && (!sc.steps || sc.steps.length === 0)) {
      semanticErrors.push(`scenes.${i}: kind "steps" requires a non-empty "steps" array`);
    }
    if (sc.kind === 'compare' && !sc.compare) {
      semanticErrors.push(`scenes.${i}: kind "compare" requires a "compare" object`);
    }
  }
  if (type === 'compare' && !spec.scenes.some((s) => Boolean(s.compare))) {
    semanticErrors.push(
      'scenes: data-pharos-motion="compare" requires at least one scene with a "compare" object',
    );
  }

  if (semanticErrors.length > 0) {
    return { ok: false, errors: semanticErrors };
  }

  return { ok: true, value: { type, spec } };
}
