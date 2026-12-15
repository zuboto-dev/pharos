import {
  compareDeploymentParity,
  DEPLOYMENT_STAGE_DEFS,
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
  env: DeploymentEnvironment | null;
  status: DeploymentStatus;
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
  configuredCount: number;
  nonProdConfiguredCount: number;
  inSyncCount: number;
  healthyCount: number;
  issueCount: number;
  driftCount: number;
  remoteProbeCount: number;
  productionVersion: string | null;
  productionSha: string | null;
  productionStatus: DeploymentStatus;
}

export interface DeploymentsGraphLayout {
  width: number;
  height: number;
  summaryY: number;
  zones: DeploymentZoneBox[];
  nodes: DeploymentGraphNode[];
  edges: DeploymentGraphEdge[];
  summary: DeploymentGraphSummary;
}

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
 * Pure deterministic layout for the 5-stage Deployment Pipeline graph:
 *   LOCAL  [ Local Dev ──▶ Local Stage ]  ──▶  REMOTE [ Remote Dev ──▶ Remote Stage ──▶ Production ]
 */
export function computeDeploymentsGraphLayout(data: Pick<MapData, 'project'>): DeploymentsGraphLayout {
  const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>(
    (data.project.deployments ?? []).map((e) => [e.key, e]),
  );

  const prodEnv = byKey.get('remote_production') ?? null;
  const prodReference =
    prodEnv && prodEnv.status !== 'not_configured' && (prodEnv.version || prodEnv.commitSha)
      ? prodEnv
      : null;

  const localZoneX = PAD_X;
  const localZoneW = ZONE_PAD_X * 2 + CARD_W * 2 + INNER_GAP;
  const remoteZoneX = localZoneX + localZoneW + ZONE_GAP;
  const remoteZoneW = ZONE_PAD_X * 2 + CARD_W * 3 + INNER_GAP * 2;
  const zoneH = ZONE_PAD_TOP + CARD_H + ZONE_PAD_BOTTOM;
  const cardY = ZONE_Y + ZONE_PAD_TOP;

  const zones: DeploymentZoneBox[] = [
    { scope: 'local', label: 'Local', box: { x: localZoneX, y: ZONE_Y, w: localZoneW, h: zoneH } },
    { scope: 'remote', label: 'Remote', box: { x: remoteZoneX, y: ZONE_Y, w: remoteZoneW, h: zoneH } },
  ];

  const cardXFor = (def: DeploymentStageDef): number => {
    if (def.scope === 'local') {
      return localZoneX + ZONE_PAD_X + def.order * (CARD_W + INNER_GAP);
    }
    const remoteIdx = def.order - 2;
    return remoteZoneX + ZONE_PAD_X + remoteIdx * (CARD_W + INNER_GAP);
  };

  let configuredCount = 0;
  let nonProdConfiguredCount = 0;
  let inSyncCount = 0;
  let healthyCount = 0;
  let issueCount = 0;
  let driftCount = 0;
  let remoteProbeCount = 0;

  const nodes: DeploymentGraphNode[] = DEPLOYMENT_STAGE_DEFS.map((def) => {
    const env = byKey.get(def.key) ?? null;
    const status: DeploymentStatus = env?.status ?? 'not_configured';
    const isConfigured = env !== null && status !== 'not_configured';
    if (isConfigured) {
      configuredCount += 1;
      if (def.key !== 'remote_production') nonProdConfiguredCount += 1;
    }
    if (status === 'healthy') healthyCount += 1;
    if (status === 'degraded' || status === 'down') issueCount += 1;
    if (def.scope === 'remote' && env?.healthUrl) remoteProbeCount += 1;

    let drift: DeploymentDriftState = 'none';
    if (def.key === 'remote_production') {
      drift = prodReference ? 'baseline' : 'none';
    } else if (env && isConfigured && prodReference) {
      drift = compareDeploymentParity(env, prodReference);
      if (drift === 'differs') driftCount += 1;
      if (drift === 'in_sync') inSyncCount += 1;
    }

    return {
      def,
      env,
      status,
      label: env?.label?.trim() || def.label,
      version: env?.version ?? null,
      commitSha: env?.commitSha ?? null,
      branch: env?.branch ?? null,
      url: env?.url ?? null,
      hostLabel: extractHostLabel(env?.url),
      healthUrl: env?.healthUrl ?? null,
      note: env?.note ?? null,
      probeNote: env?.probeNote ?? null,
      updatedBy: env?.updatedBy ?? null,
      deployedAt: env?.deployedAt ?? null,
      checkedAt: env?.checkedAt ?? null,
      updatedAt: env?.updatedAt ?? null,
      drift,
      box: { x: cardXFor(def), y: cardY, w: CARD_W, h: CARD_H },
    };
  });

  // Connect consecutive pipeline stages with promotion/sync arrows
  const edges: DeploymentGraphEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const from = nodes[i]!;
    const to = nodes[i + 1]!;
    const x1 = from.box.x + from.box.w;
    const y1 = Math.round(from.box.y + from.box.h / 2);
    const x2 = to.box.x;
    const y2 = y1;

    const fromReady = from.env !== null && from.status !== 'not_configured' && Boolean(from.version || from.commitSha);
    const toReady = to.env !== null && to.status !== 'not_configured' && Boolean(to.version || to.commitSha);

    let kind: DeploymentEdgeKind = 'inactive';
    let label: string | undefined;
    if (fromReady && toReady) {
      const parity = compareDeploymentParity(from.env!, to.env!);
      if (parity === 'in_sync') {
        kind = 'synced';
      } else if (parity === 'differs') {
        kind = 'promote';
        label = 'Diff';
      }
    } else if (fromReady && !toReady) {
      kind = 'inactive';
    }

    edges.push({ from: from.def.key, to: to.def.key, x1, y1, x2, y2, kind, label });
  }

  return {
    width: remoteZoneX + remoteZoneW + PAD_X,
    height: ZONE_Y + zoneH + BOTTOM_PAD,
    summaryY: SUMMARY_Y,
    zones,
    nodes,
    edges,
    summary: {
      configuredCount,
      nonProdConfiguredCount,
      inSyncCount,
      healthyCount,
      issueCount,
      driftCount,
      remoteProbeCount,
      productionVersion: prodReference?.version ?? null,
      productionSha: prodReference?.commitSha ?? null,
      productionStatus: prodEnv?.status ?? 'not_configured',
    },
  };
}
