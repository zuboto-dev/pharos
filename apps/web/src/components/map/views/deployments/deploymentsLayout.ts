import {
  areCommitShasEquivalent,
  compareDeploymentParity,
  DEPLOYMENT_STAGE_DEFS,
  isProbeableDeploymentScope,
  type DeploymentDriftState,
  type DeploymentEnvironment,
  type DeploymentScope,
  type DeploymentStageDef,
  type DeploymentStageKey,
  type DeploymentStatus,
} from '@pharos/schema';
import type { MapData } from '../../types';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DeploymentGraphNode {
  def: DeploymentStageDef;
  env: DeploymentEnvironment;
  status: DeploymentStatus;
  zoneLabel: string;
  customZone: string | null;
  label: string;
  version: string | null;
  commitSha: string | null;
  branch: string | null;
  url: string | null;
  hostLabel: string | null;
  healthUrl: string | null;
  note: string | null;
  probeNote: string | null;
  updatedBy: string | null;
  deployedAt: string | null;
  checkedAt: string | null;
  updatedAt: string | null;
  drift: DeploymentDriftState;
  box: Box;
}

export interface DeploymentZoneBox {
  scope: DeploymentScope;
  label: string;
  isPlannedOnly: boolean;
  box: Box;
}

export type DeploymentEdgeKind = 'synced' | 'promote' | 'inactive';

export interface DeploymentGraphEdge {
  from: DeploymentStageKey;
  to: DeploymentStageKey;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: DeploymentEdgeKind;
  label?: string;
}

export interface DeploymentGraphSummary {
  activeCount: number;
  plannedCount: number;
  nonBaselineActiveCount: number;
  inSyncCount: number;
  allActiveInSync: boolean;
  healthyCount: number;
  issueCount: number;
  driftCount: number;
  probeableCount: number;
  productionZoneLabel: string | null;
  productionVersion: string | null;
  productionSha: string | null;
  productionStatus: DeploymentStatus;
}

export interface DeploymentsGraphLayout {
  width: number;
  height: number;
  summaryY: number;
  zones: DeploymentZoneBox[];
  zoneLabels: Record<DeploymentScope, string>;
  nodes: DeploymentGraphNode[];
  edges: DeploymentGraphEdge[];
  availableToAdd: DeploymentStageDef[];
  summary: DeploymentGraphSummary;
}

const SCOPE_ORDER: readonly DeploymentScope[] = ['local', 'remote', 'cloud'];
const DEFAULT_ZONE_LABELS: Record<DeploymentScope, string> = {
  local: 'Local',
  remote: 'Remote',
  cloud: 'Cloud',
};

const PAD_X = 24;
const SUMMARY_Y = 10;
const ZONE_Y = 38;
const ZONE_PAD_X = 14;
const ZONE_PAD_TOP = 34;
const ZONE_PAD_BOTTOM = 16;
const CARD_W = 208;
const CARD_H = 192;
const INNER_GAP = 40;
const ZONE_GAP = 48;
const BOTTOM_PAD = 24;
const EMPTY_WIDTH = 640;

function extractHostLabel(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return null;
  }
}

export function shortCommitSha(sha: string | null | undefined): string | null {
  if (!sha) return null;
  const trimmed = sha.trim();
  if (!trimmed) return null;
  return trimmed.length > 10 ? trimmed.slice(0, 7) : trimmed;
}

/**
 * Pure deterministic layout for the Deployment Pipeline graph:
 * Renders ONLY active and explicitly planned stages grouped by scope (`local` -> `remote` -> `cloud`),
 * omitting unconfigured (`not_configured`) stages and empty zones.
 */
export function computeDeploymentsGraphLayout(data: Pick<MapData, 'project'>): DeploymentsGraphLayout {
  const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>(
    (data.project.deployments ?? []).map((e) => [e.key, e]),
  );

  const visibleEntries: Array<{ def: DeploymentStageDef; env: DeploymentEnvironment }> = [];
  const availableToAdd: DeploymentStageDef[] = [];

  for (const def of DEPLOYMENT_STAGE_DEFS) {
    const env = byKey.get(def.key);
    if (env && env.status !== 'not_configured') {
      visibleEntries.push({ def, env });
    } else {
      availableToAdd.push(def);
    }
  }

  // Resolve each scope's display zone label from its first visible entry with a custom `zone`
  const zoneLabels: Record<DeploymentScope, string> = { ...DEFAULT_ZONE_LABELS };
  for (const scope of SCOPE_ORDER) {
    const custom = visibleEntries.find(
      (entry) => entry.def.scope === scope && Boolean(entry.env.zone?.trim()),
    )?.env.zone?.trim();
    if (custom) zoneLabels[scope] = custom;
  }

  // Choose the active production baseline (prefer active remote_production, then active cloud_production)
  const isBaselineCandidate = (env: DeploymentEnvironment | undefined): env is DeploymentEnvironment =>
    Boolean(
      env &&
        env.status !== 'not_configured' &&
        env.status !== 'planned' &&
        (env.version || env.commitSha),
    );
  const remoteProd = byKey.get('remote_production');
  const cloudProd = byKey.get('cloud_production');
  const baselineEnv: DeploymentEnvironment | null = isBaselineCandidate(remoteProd)
    ? remoteProd
    : isBaselineCandidate(cloudProd)
      ? cloudProd
      : null;

  const zoneH = ZONE_PAD_TOP + CARD_H + ZONE_PAD_BOTTOM;
  const cardY = ZONE_Y + ZONE_PAD_TOP;

  const zones: DeploymentZoneBox[] = [];
  const cardXByKey = new Map<DeploymentStageKey, number>();
  let cursorX = PAD_X;

  for (const scope of SCOPE_ORDER) {
    const scopeEntries = visibleEntries.filter((e) => e.def.scope === scope);
    if (scopeEntries.length === 0) continue;

    const w = ZONE_PAD_X * 2 + scopeEntries.length * CARD_W + (scopeEntries.length - 1) * INNER_GAP;
    const isPlannedOnly = scopeEntries.every((e) => e.env.status === 'planned');
    zones.push({
      scope,
      label: zoneLabels[scope],
      isPlannedOnly,
      box: { x: cursorX, y: ZONE_Y, w, h: zoneH },
    });

    scopeEntries.forEach((entry, idx) => {
      cardXByKey.set(entry.def.key, cursorX + ZONE_PAD_X + idx * (CARD_W + INNER_GAP));
    });

    cursorX += w + ZONE_GAP;
  }

  let activeCount = 0;
  let plannedCount = 0;
  let nonBaselineActiveCount = 0;
  let inSyncCount = 0;
  let healthyCount = 0;
  let issueCount = 0;
  let driftCount = 0;
  let probeableCount = 0;

  const nodes: DeploymentGraphNode[] = visibleEntries.map(({ def, env }) => {
    const status = env.status;
    const isPlanned = status === 'planned';
    const zoneLabel = zoneLabels[def.scope];

    if (isPlanned) {
      plannedCount += 1;
    } else {
      activeCount += 1;
      if (!baselineEnv || def.key !== baselineEnv.key) {
        nonBaselineActiveCount += 1;
      }
    }
    if (status === 'healthy') healthyCount += 1;
    if (status === 'degraded' || status === 'down') issueCount += 1;
    if (!isPlanned && isProbeableDeploymentScope(def.scope) && env.healthUrl) {
      probeableCount += 1;
    }

    let drift: DeploymentDriftState = 'none';
    if (baselineEnv && def.key === baselineEnv.key) {
      drift = 'baseline';
    } else if (!isPlanned && baselineEnv) {
      drift = compareDeploymentParity(env, baselineEnv);
      if (drift === 'differs') driftCount += 1;
      if (drift === 'in_sync') inSyncCount += 1;
    }

    return {
      def,
      env,
      status,
      zoneLabel,
      customZone: env.zone?.trim() || null,
      label: env.label?.trim() || `${zoneLabel} ${def.shortLabel}`,
      version: env.version ?? null,
      commitSha: env.commitSha ?? null,
      branch: env.branch ?? null,
      url: env.url ?? null,
      hostLabel: extractHostLabel(env.url),
      healthUrl: env.healthUrl ?? null,
      note: env.note ?? null,
      probeNote: env.probeNote ?? null,
      updatedBy: env.updatedBy ?? null,
      deployedAt: env.deployedAt ?? null,
      checkedAt: env.checkedAt ?? null,
      updatedAt: env.updatedAt ?? null,
      drift,
      box: { x: cardXByKey.get(def.key) ?? PAD_X, y: cardY, w: CARD_W, h: CARD_H },
    };
  });

  // Connect consecutive visible pipeline stages with promotion/sync arrows
  const edges: DeploymentGraphEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const from = nodes[i]!;
    const to = nodes[i + 1]!;
    const x1 = from.box.x + from.box.w;
    const y1 = Math.round(from.box.y + from.box.h / 2);
    const x2 = to.box.x;
    const y2 = y1;

    const fromReady = from.status !== 'planned' && Boolean(from.version || from.commitSha);
    const toReady = to.status !== 'planned' && Boolean(to.version || to.commitSha);

    let kind: DeploymentEdgeKind = 'inactive';
    let label: string | undefined;
    if (fromReady && toReady) {
      const parity = compareDeploymentParity(from.env, to.env);
      if (parity === 'in_sync') {
        kind = 'synced';
      } else if (parity === 'differs') {
        kind = 'promote';
        label = 'Diff';
      }
    }

    edges.push({ from: from.def.key, to: to.def.key, x1, y1, x2, y2, kind, label });
  }

  const activeShas = nodes
    .filter((n) => n.status !== 'planned' && Boolean(n.commitSha?.trim()))
    .map((n) => n.commitSha!.trim());
  let hasActiveShaConflict = false;
  for (let i = 0; i < activeShas.length && !hasActiveShaConflict; i += 1) {
    for (let j = i + 1; j < activeShas.length; j += 1) {
      if (!areCommitShasEquivalent(activeShas[i], activeShas[j])) {
        hasActiveShaConflict = true;
        break;
      }
    }
  }
  const allActiveInSync = Boolean(
    baselineEnv &&
      nonBaselineActiveCount > 0 &&
      inSyncCount === nonBaselineActiveCount &&
      driftCount === 0 &&
      !hasActiveShaConflict &&
      !edges.some((e) => e.kind === 'promote'),
  );

  const width = zones.length > 0 ? cursorX - ZONE_GAP + PAD_X : EMPTY_WIDTH;
  const productionZoneLabel = baselineEnv
    ? zoneLabels[visibleEntries.find((e) => e.def.key === baselineEnv.key)!.def.scope]
    : null;

  return {
    width,
    height: ZONE_Y + zoneH + BOTTOM_PAD,
    summaryY: SUMMARY_Y,
    zones,
    zoneLabels,
    nodes,
    edges,
    availableToAdd,
    summary: {
      activeCount,
      plannedCount,
      nonBaselineActiveCount,
      inSyncCount,
      allActiveInSync,
      healthyCount,
      issueCount,
      driftCount,
      probeableCount,
      productionZoneLabel,
      productionVersion: baselineEnv?.version ?? null,
      productionSha: baselineEnv?.commitSha ?? null,
      productionStatus: baselineEnv?.status ?? 'not_configured',
    },
  };
}
