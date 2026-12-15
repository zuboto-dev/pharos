import { z } from 'zod';

export const DEPLOYMENT_STAGE_KEYS = [
  'local_dev',
  'local_stage',
  'remote_dev',
  'remote_stage',
  'remote_production',
  'cloud_dev',
  'cloud_stage',
  'cloud_production',
] as const;

export const DeploymentStageKeySchema = z.enum(DEPLOYMENT_STAGE_KEYS);
export type DeploymentStageKey = z.infer<typeof DeploymentStageKeySchema>;

export const DeploymentScopeSchema = z.enum(['local', 'remote', 'cloud']);
export type DeploymentScope = z.infer<typeof DeploymentScopeSchema>;

export const DeploymentStatusSchema = z.enum([
  'healthy',
  'deploying',
  'degraded',
  'down',
  'stopped',
  'planned',
  'unknown',
  'not_configured',
]);
export type DeploymentStatus = z.infer<typeof DeploymentStatusSchema>;

export interface DeploymentStageDef {
  key: DeploymentStageKey;
  scope: DeploymentScope;
  defaultZoneLabel: string;
  shortLabel: string;
  label: string;
  order: number;
}

export const DEPLOYMENT_STAGE_DEFS: readonly DeploymentStageDef[] = [
  { key: 'local_dev', scope: 'local', defaultZoneLabel: 'Local', shortLabel: 'Dev', label: 'Local Dev', order: 0 },
  { key: 'local_stage', scope: 'local', defaultZoneLabel: 'Local', shortLabel: 'Stage', label: 'Local Stage', order: 1 },
  { key: 'remote_dev', scope: 'remote', defaultZoneLabel: 'Remote', shortLabel: 'Dev', label: 'Remote Dev', order: 2 },
  { key: 'remote_stage', scope: 'remote', defaultZoneLabel: 'Remote', shortLabel: 'Stage', label: 'Remote Stage', order: 3 },
  {
    key: 'remote_production',
    scope: 'remote',
    defaultZoneLabel: 'Remote',
    shortLabel: 'Production',
    label: 'Remote Production',
    order: 4,
  },
  { key: 'cloud_dev', scope: 'cloud', defaultZoneLabel: 'Cloud', shortLabel: 'Dev', label: 'Cloud Dev', order: 5 },
  { key: 'cloud_stage', scope: 'cloud', defaultZoneLabel: 'Cloud', shortLabel: 'Stage', label: 'Cloud Stage', order: 6 },
  {
    key: 'cloud_production',
    scope: 'cloud',
    defaultZoneLabel: 'Cloud',
    shortLabel: 'Production',
    label: 'Cloud Production',
    order: 7,
  },
] as const;

export function isProbeableDeploymentScope(scope: DeploymentScope): boolean {
  return scope === 'remote' || scope === 'cloud';
}

const DEPLOYMENT_STAGE_DEF_BY_KEY = new Map<DeploymentStageKey, DeploymentStageDef>(
  DEPLOYMENT_STAGE_DEFS.map((d) => [d.key, d]),
);

export function getDeploymentStageDef(key: DeploymentStageKey): DeploymentStageDef {
  return DEPLOYMENT_STAGE_DEF_BY_KEY.get(key)!;
}

// eslint-disable-next-line no-control-regex
const UNSAFE_URL_CHAR_RE = /[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069\s]/;
const HTTP_URL_RE = /^https?:\/\/([^/?#]+)(?:[/?#].*)?$/i;

/**
 * Validates an app or health endpoint URL for deployment stages:
 * strictly http:// or https://, valid host[:port], no embedded credentials, no control/whitespace chars.
 */
export function isSafeDeploymentUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 500 || UNSAFE_URL_CHAR_RE.test(s)) return false;
  const match = HTTP_URL_RE.exec(s);
  if (!match?.[1]) return false;
  const authority = match[1];
  if (authority.includes('@')) return false;
  let host = authority;
  let portStr: string | undefined;
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx <= 1) return false;
    host = authority.slice(1, closeIdx);
    const rest = authority.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(':')) return false;
      portStr = rest.slice(1);
    }
    if (!/^[0-9a-fA-F:]+$/.test(host)) return false;
  } else {
    const colonIdx = authority.lastIndexOf(':');
    if (colonIdx !== -1) {
      host = authority.slice(0, colonIdx);
      portStr = authority.slice(colonIdx + 1);
    }
    if (!host || host.includes(':') || !/^[A-Za-z0-9.-]+$/.test(host)) return false;
    if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  }
  if (portStr !== undefined) {
    if (!/^\d{1,5}$/.test(portStr)) return false;
    const port = Number.parseInt(portStr, 10);
    if (port < 1 || port > 65535) return false;
  }
  return true;
}

const SafeDeploymentUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(isSafeDeploymentUrl, {
    message: 'Deployment URL must be a valid http(s):// URL without embedded credentials',
  });

export const DeploymentEnvironmentSchema = z.object({
  key: DeploymentStageKeySchema,
  zone: z.string().trim().min(1).max(40).optional(),
  label: z.string().trim().min(1).max(60).optional(),
  status: DeploymentStatusSchema,
  version: z.string().trim().min(1).max(60).optional(),
  commitSha: z.string().trim().min(1).max(64).optional(),
  branch: z.string().trim().min(1).max(120).optional(),
  url: SafeDeploymentUrlSchema.optional(),
  healthUrl: SafeDeploymentUrlSchema.optional(),
  note: z.string().trim().min(1).max(280).optional(),
  probeNote: z.string().trim().min(1).max(280).optional(),
  updatedBy: z.string().trim().min(1).max(120).optional(),
  deployedAt: z.string().min(1).optional(),
  checkedAt: z.string().min(1).optional(),
  updatedAt: z.string().min(1),
});
export type DeploymentEnvironment = z.infer<typeof DeploymentEnvironmentSchema>;

export const UpsertDeploymentEnvironmentInputSchema = z.object({
  key: DeploymentStageKeySchema,
  zone: z.string().trim().min(1).max(40).nullable().optional(),
  label: z.string().trim().min(1).max(60).nullable().optional(),
  status: DeploymentStatusSchema.optional(),
  version: z.string().trim().min(1).max(60).nullable().optional(),
  commitSha: z.string().trim().min(1).max(64).nullable().optional(),
  branch: z.string().trim().min(1).max(120).nullable().optional(),
  url: SafeDeploymentUrlSchema.nullable().optional(),
  healthUrl: SafeDeploymentUrlSchema.nullable().optional(),
  note: z.string().trim().min(1).max(280).nullable().optional(),
  probeNote: z.string().trim().min(1).max(280).nullable().optional(),
  updatedBy: z.string().trim().min(1).max(120).optional(),
  deployedAt: z.string().min(1).nullable().optional(),
  checkedAt: z.string().min(1).nullable().optional(),
});
export type UpsertDeploymentEnvironmentInput = z.infer<typeof UpsertDeploymentEnvironmentInputSchema>;

export const PatchProjectDeploymentsInputSchema = z
  .object({
    deployments: z.array(UpsertDeploymentEnvironmentInputSchema).min(1).max(8),
  })
  .strict();
export type PatchProjectDeploymentsInput = z.infer<typeof PatchProjectDeploymentsInputSchema>;

export const ProbeProjectDeploymentsInputSchema = z
  .object({
    keys: z.array(DeploymentStageKeySchema).min(1).max(8).optional(),
  })
  .strict();
export type ProbeProjectDeploymentsInput = z.infer<typeof ProbeProjectDeploymentsInputSchema>;

export type DeploymentDriftState = 'baseline' | 'in_sync' | 'differs' | 'none';

/**
 * Case-insensitive, prefix-aware commit SHA equivalence (e.g., 7-char short SHA vs full 40-char SHA).
 */
export function areCommitShasEquivalent(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const aSha = a?.trim().toLowerCase() || '';
  const bSha = b?.trim().toLowerCase() || '';
  if (!aSha || !bSha) return false;
  const shortLen = Math.min(aSha.length, bSha.length);
  return shortLen >= 7 ? aSha.slice(0, shortLen) === bSha.slice(0, shortLen) : aSha === bSha;
}

/**
 * Compares an upstream stage's deployed version/commit against a reference stage (typically Production).
 * Commit SHAs are compared case-insensitively with prefix-aware matching (e.g. 7-char vs 40-char SHA).
 * If both version and commitSha are present on both stages, both must match to report `in_sync`.
 */
export function compareDeploymentParity(
  stage: Pick<DeploymentEnvironment, 'version' | 'commitSha' | 'status'>,
  reference: Pick<DeploymentEnvironment, 'version' | 'commitSha' | 'status'> | null | undefined,
): DeploymentDriftState {
  if (!reference) return 'none';
  if (
    stage.status === 'not_configured' ||
    stage.status === 'planned' ||
    reference.status === 'not_configured' ||
    reference.status === 'planned'
  ) {
    return 'none';
  }
  const aSha = stage.commitSha?.trim().toLowerCase() || '';
  const bSha = reference.commitSha?.trim().toLowerCase() || '';
  const aVer = stage.version?.trim().toLowerCase() || '';
  const bVer = reference.version?.trim().toLowerCase() || '';
  const canCompareSha = Boolean(aSha && bSha);
  const canCompareVer = Boolean(aVer && bVer);
  if (!canCompareSha && !canCompareVer) return 'none';
  if (canCompareSha && !areCommitShasEquivalent(aSha, bSha)) return 'differs';
  if (canCompareVer && aVer !== bVer) return 'differs';
  return 'in_sync';
}

/**
 * Normalizes a project's stored deployment environments into canonical pipeline order
 * (`local_dev`..`local_stage`, `remote_dev`..`remote_production`, `cloud_dev`..`cloud_production`),
 * deduplicating by `key` (last write wins).
 */
export function normalizeProjectDeployments(
  raw: readonly DeploymentEnvironment[] | undefined | null,
): DeploymentEnvironment[] {
  if (!raw || raw.length === 0) return [];
  const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>();
  for (const env of raw) {
    byKey.set(env.key, env);
  }
  const ordered: DeploymentEnvironment[] = [];
  for (const def of DEPLOYMENT_STAGE_DEFS) {
    const found = byKey.get(def.key);
    if (found) ordered.push(found);
  }
  return ordered;
}
