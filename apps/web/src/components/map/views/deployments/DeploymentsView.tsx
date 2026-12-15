import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Loader2, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import {
  getDeploymentStageDef,
  isProbeableDeploymentScope,
  isSafeDeploymentUrl,
  type DeploymentStageKey,
  type DeploymentStatus,
  type UpsertDeploymentEnvironmentInput,
} from '@pharos/schema';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { formatShortDate } from '../../../../lib/theme';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { useOwnerActions } from '../../../../state/ownerActions';
import { useWorkspace } from '../../../../state/workspace';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import type { MapViewProps } from '../../types';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, ICON_BTN, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import {
  computeDeploymentsGraphLayout,
  shortCommitSha,
  type DeploymentGraphNode,
} from './deploymentsLayout';

export const DEPLOYMENTS_HELP =
  'Active and planned deployment stages across Local, Remote, and Cloud targets. Shows live status, deployed version, commit SHA, and parity against Production. Add or remove stages anytime, customize zone names, or probe HTTPS health URLs.';

const STATUS_META: Record<DeploymentStatus, { label: string; stripe: string; fg: string }> = {
  healthy: { label: 'Healthy', stripe: 'var(--ink)', fg: 'var(--ink)' },
  deploying: { label: 'Deploying', stripe: 'var(--accent)', fg: 'var(--accent)' },
  degraded: { label: 'Degraded', stripe: 'var(--warn)', fg: 'var(--warn)' },
  down: { label: 'Down', stripe: 'var(--danger)', fg: 'var(--danger)' },
  stopped: { label: 'Stopped', stripe: 'var(--line-control)', fg: 'var(--mute)' },
  planned: { label: 'Planned', stripe: 'var(--line-control)', fg: 'var(--mute)' },
  unknown: { label: 'Unknown', stripe: 'var(--line-control)', fg: 'var(--mute)' },
  not_configured: { label: 'Not set', stripe: 'var(--line-control)', fg: 'var(--faint)' },
};

const STATUS_OPTIONS: ReadonlyArray<{ value: DeploymentStatus; label: string }> = [
  { value: 'healthy', label: 'Healthy / Live' },
  { value: 'deploying', label: 'Deploying' },
  { value: 'degraded', label: 'Degraded' },
  { value: 'down', label: 'Down' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'planned', label: 'Planned (future)' },
  { value: 'unknown', label: 'Unknown' },
];

const QUICK_STARTER_KEYS: readonly DeploymentStageKey[] = [
  'local_dev',
  'remote_stage',
  'remote_production',
  'cloud_production',
];

const LEGEND_FOOTER_H = 34;

function formatRelativeStamp(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const diffMin = Math.floor((Date.now() - ms) / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatShortDate(iso);
}

interface StageEditDraft {
  zone: string;
  status: DeploymentStatus;
  version: string;
  commitSha: string;
  branch: string;
  url: string;
  healthUrl: string;
  note: string;
}

function emptyFieldRevs(): Record<keyof StageEditDraft, number> {
  return { zone: 0, status: 0, version: 0, commitSha: 0, branch: 0, url: 0, healthUrl: 0, note: 0 };
}

function draftFromNode(node: DeploymentGraphNode): StageEditDraft {
  return {
    zone: node.zoneLabel === node.def.defaultZoneLabel ? '' : node.zoneLabel,
    status: node.status,
    version: node.version ?? '',
    commitSha: node.commitSha ?? '',
    branch: node.branch ?? '',
    url: node.url ?? '',
    healthUrl: node.healthUrl ?? '',
    note: node.note ?? '',
  };
}

/**
 * Deployments: Dynamic pipeline graph showing only active and planned stages across
 * Local, Remote (or custom-named host), and Cloud zones with live HTTPS health checks.
 */
export function DeploymentsView({
  data,
  changed,
  onlyChanged,
  selected,
  select,
  box,
  fullScreen,
  panelWidth,
  bar,
}: MapViewProps) {
  const reducedMotion = useReducedMotion();
  const decisionPanel = useDecisionParam();
  const { pushToast } = useWorkspace();
  const { updateProjectDeployments, probeProjectDeployments } = useOwnerActions();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const draftSessionRef = useRef<{
    projectId: string;
    key: DeploymentStageKey | null;
    fieldRevs: Record<keyof StageEditDraft, number>;
  }>({
    projectId: data.project.id,
    key: null,
    fieldRevs: emptyFieldRevs(),
  });

  const dirtyFieldsRef = useRef<Set<keyof StageEditDraft>>(new Set());

  const [activeKey, setActiveKey] = useState<DeploymentStageKey | null>(null);
  const [draft, setDraft] = useState<StageEditDraft | null>(null);
  const [dirtyFields, setDirtyFields] = useState<ReadonlySet<keyof StageEditDraft>>(() => new Set());
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addingStage, setAddingStage] = useState(false);
  const [pendingProbeKeys, setPendingProbeKeys] = useState<ReadonlySet<DeploymentStageKey>>(
    () => new Set(),
  );

  const layout = useMemo(() => computeDeploymentsGraphLayout(data), [data]);

  const clearInspectorState = useCallback((projectId: string) => {
    draftSessionRef.current = {
      projectId,
      key: null,
      fieldRevs: emptyFieldRevs(),
    };
    dirtyFieldsRef.current = new Set();
    setActiveKey(null);
    setDraft(null);
    setDirtyFields(new Set());
    setFormError(null);
  }, []);

  // Reset inspector when switching projects
  useEffect(() => {
    clearInspectorState(data.project.id);
  }, [clearInspectorState, data.project.id]);

  // Close our deployment inspector if MapFrame opens another entity or decision panel
  useEffect(() => {
    if (selected || decisionPanel.openId) {
      clearInspectorState(data.project.id);
    }
  }, [clearInspectorState, data.project.id, decisionPanel.openId, selected]);

  const activeNode = useMemo(
    () => (activeKey ? layout.nodes.find((n) => n.def.key === activeKey) ?? null : null),
    [activeKey, layout.nodes],
  );

  // Sync ONLY untouched fields when live SSE or health checks refresh the open stage
  useEffect(() => {
    if (!activeNode) return;
    const fresh = draftFromNode(activeNode);
    setDraft((prev) => {
      if (!prev) return fresh;
      const next: StageEditDraft = { ...prev };
      let changedAny = false;
      (Object.keys(fresh) as Array<keyof StageEditDraft>).forEach((field) => {
        if (!dirtyFieldsRef.current.has(field) && next[field] !== fresh[field]) {
          (next as unknown as Record<string, unknown>)[field] = fresh[field];
          changedAny = true;
        }
      });
      return changedAny ? next : prev;
    });
  }, [activeNode, dirtyFields]);

  const updateDraftField = useCallback(
    <K extends keyof StageEditDraft>(field: K, value: StageEditDraft[K]) => {
      draftSessionRef.current.fieldRevs[field] += 1;
      dirtyFieldsRef.current.add(field);
      setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
      setDirtyFields(new Set(dirtyFieldsRef.current));
    },
    [],
  );

  // Keep draft synced when clicking a different stage card
  const openStageInspector = useCallback(
    (node: DeploymentGraphNode) => {
      if (selected) select(null);
      if (decisionPanel.openId) decisionPanel.close();
      draftSessionRef.current = {
        projectId: data.project.id,
        key: node.def.key,
        fieldRevs: emptyFieldRevs(),
      };
      dirtyFieldsRef.current = new Set();
      setActiveKey(node.def.key);
      setDraft(draftFromNode(node));
      setDirtyFields(new Set());
      setFormError(null);
    },
    [data.project.id, decisionPanel, select, selected],
  );

  const closeInspector = useCallback(
    (restoreFocus = false) => {
      const closingKey = activeKey;
      clearInspectorState(data.project.id);
      if (restoreFocus && closingKey) {
        const card = containerRef.current?.querySelector<HTMLButtonElement>(
          `[data-deployment-card="${closingKey}"]`,
        );
        card?.focus();
      }
    },
    [activeKey, clearInspectorState, data.project.id],
  );

  const canvasHeight = Math.max(240, box.height - LEGEND_FOOTER_H);
  const effectivePanelW = activeNode
    ? PANEL_W
    : panelWidth || (decisionPanel.openId ? DECISION_PANEL_W : 0);
  const visibleWidth =
    box.width > effectivePanelW + 160 ? box.width - effectivePanelW : box.width;

  const fitScale = useMemo(() => {
    if (box.width <= 0) return 1;
    const w = (visibleWidth - MAP_PAD_X * 2) / layout.width;
    const h = canvasHeight > 0 ? (canvasHeight - MAP_PAD_Y * 2) / layout.height : w;
    const s = Math.min(w, h);
    return Number(
      Math.max(MIN_MAP_ZOOM, fullScreen ? Math.min(EXPANDED_FIT_MAX, s) : Math.min(1, s)).toFixed(
        2,
      ),
    );
  }, [box.width, canvasHeight, fullScreen, layout.height, layout.width, visibleWidth]);

  const centeredX = (s: number) =>
    Math.max(MAP_PAD_X, Math.round((visibleWidth - layout.width * s) / 2));

  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => ({ x: visibleWidth / 2, y: canvasHeight / 2 }),
  });
  const { pan, scale, autoCenter, setPan } = camera;

  useEffect(() => {
    if (!autoCenter || box.width <= 0) return;
    const x = centeredX(scale);
    if (x !== pan.x || pan.y !== MAP_PAD_Y) setPan({ x, y: MAP_PAD_Y });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCenter, box.width, layout.width, scale, visibleWidth]);

  const resetNormalSize = useCallback(() => {
    camera.jumpTo({ scale: 1, pan: { x: centeredX(1), y: MAP_PAD_Y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width, layout.width, visibleWidth]);

  const fitToBox = useCallback(() => {
    const f = computeFitViewport({
      contentWidth: layout.width,
      contentHeight: layout.height,
      viewportWidth: Math.max(240, visibleWidth),
      viewportHeight: canvasHeight,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: f.scale, pan: { x: f.x, y: f.y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasHeight, fitScale, layout.height, layout.width, visibleWidth]);

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest('button, a, select, input, textarea, [data-map-card]')) {
      return;
    }
    if (activeKey) closeInspector();
  };

  const onContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && activeKey) {
      e.preventDefault();
      e.stopPropagation();
      closeInspector(true);
    }
  };

  const onViewportKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && activeKey) {
      e.preventDefault();
      closeInspector(true);
      return;
    }
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };

  const probeableKeys = useMemo(
    () =>
      layout.nodes
        .filter(
          (n) =>
            n.status !== 'planned' &&
            isProbeableDeploymentScope(n.def.scope) &&
            Boolean(n.healthUrl),
        )
        .map((n) => n.def.key),
    [layout.nodes],
  );

  const runProbe = async (keys?: readonly DeploymentStageKey[]) => {
    const targetKeys = keys && keys.length > 0 ? [...keys] : probeableKeys;
    if (targetKeys.length === 0) {
      pushToast('No active stages have a health URL configured yet', 'info');
      return;
    }
    if (targetKeys.some((k) => pendingProbeKeys.has(k))) return;
    setPendingProbeKeys((prev) => {
      const next = new Set(prev);
      for (const k of targetKeys) next.add(k);
      return next;
    });
    try {
      const outcome = await probeProjectDeployments(data.project.id, keys);
      if (!outcome.ok) {
        pushToast(outcome.error ?? 'Could not check deployment health', 'info');
        return;
      }
      const checked = outcome.results.filter((r) => !r.skipped);
      if (checked.length === 0) {
        pushToast('No active stages have a health URL configured yet', 'info');
        return;
      }
      const healthyCount = checked.filter((r) => r.status === 'healthy').length;
      const single = checked.length === 1 ? checked[0]! : null;
      const singleNode = single ? layout.nodes.find((n) => n.def.key === single.key) : null;
      const summaryMsg = single
        ? `${singleNode?.label ?? getDeploymentStageDef(single.key).label}: ${STATUS_META[single.status].label}${single.version ? ` (${single.version})` : ''}`
        : `Checked ${checked.length} stages · ${healthyCount} healthy`;
      pushToast(summaryMsg, 'info');
    } finally {
      setPendingProbeKeys((prev) => {
        const next = new Set(prev);
        for (const k of targetKeys) next.delete(k);
        return next;
      });
    }
  };

  const handleAddStage = async (key: DeploymentStageKey) => {
    if (addingStage || saving) return;
    const def = getDeploymentStageDef(key);
    const existingScopeNode = layout.nodes.find((n) => n.def.scope === def.scope);
    const inheritedZone =
      existingScopeNode && existingScopeNode.zoneLabel !== def.defaultZoneLabel
        ? existingScopeNode.zoneLabel
        : null;
    const defaultStatus: DeploymentStatus =
      def.scope === 'cloud' && (!existingScopeNode || existingScopeNode.status === 'planned')
        ? 'planned'
        : 'unknown';
    const projectId = data.project.id;

    if (selected) select(null);
    if (decisionPanel.openId) decisionPanel.close();
    const session = {
      projectId,
      key,
      fieldRevs: emptyFieldRevs(),
    };
    draftSessionRef.current = session;
    dirtyFieldsRef.current = new Set();
    setActiveKey(key);
    setDraft(null);
    setDirtyFields(new Set());
    setFormError(null);
    setAddingStage(true);
    try {
      const ok = await updateProjectDeployments(projectId, [
        {
          key,
          zone: inheritedZone,
          status: defaultStatus,
          updatedBy: 'owner',
        },
      ]);
      if (ok) {
        const zoneLabel = inheritedZone ?? def.defaultZoneLabel;
        pushToast(`Added ${zoneLabel} ${def.shortLabel}`, 'info');
      } else if (draftSessionRef.current === session) {
        clearInspectorState(projectId);
      }
    } finally {
      setAddingStage(false);
    }
  };

  const handleRemoveStage = async () => {
    if (!activeNode || saving || addingStage) return;
    const session = draftSessionRef.current;
    const saveProjectId = session.projectId;
    const saveKey = activeNode.def.key;
    const removedLabel = activeNode.label;
    setFormError(null);
    setSaving(true);
    try {
      const ok = await updateProjectDeployments(saveProjectId, [
        {
          key: saveKey,
          status: 'not_configured',
          label: null,
          version: null,
          commitSha: null,
          branch: null,
          url: null,
          healthUrl: null,
          note: null,
          probeNote: null,
          deployedAt: null,
          checkedAt: null,
          updatedBy: 'owner',
        },
      ]);
      if (ok) {
        if (draftSessionRef.current === session) {
          clearInspectorState(saveProjectId);
        }
        pushToast(`Removed ${removedLabel}`, 'info');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNode || !draft || saving || addingStage || dirtyFields.size === 0) return;

    const canProbe = isProbeableDeploymentScope(activeNode.def.scope);
    const cleanUrl = draft.url.trim();
    const cleanHealthUrl = draft.healthUrl.trim();
    if (dirtyFields.has('url') && cleanUrl && !isSafeDeploymentUrl(cleanUrl)) {
      setFormError('App URL must start with http:// or https:// without credentials.');
      return;
    }
    if (dirtyFields.has('healthUrl') && cleanHealthUrl) {
      if (!isSafeDeploymentUrl(cleanHealthUrl)) {
        setFormError('Health URL must start with https:// without credentials.');
        return;
      }
      if (canProbe && !cleanHealthUrl.toLowerCase().startsWith('https://')) {
        setFormError('Health URL must use https:// for safe live checks.');
        return;
      }
    }

    // Submit only fields explicitly modified by the owner so concurrent agent/SSE updates to
    // other fields are never overwritten by stale form values.
    const submittedFields: Array<keyof StageEditDraft> = [];
    const payload: UpsertDeploymentEnvironmentInput = {
      key: activeNode.def.key,
      updatedBy: 'owner',
    };
    const nextZoneVal = draft.zone.trim() || null;
    if (dirtyFields.has('zone')) {
      payload.zone = nextZoneVal;
      submittedFields.push('zone');
    }
    if (dirtyFields.has('status')) {
      payload.status = draft.status;
      submittedFields.push('status');
    }
    if (dirtyFields.has('version')) {
      payload.version = draft.version.trim() || null;
      submittedFields.push('version');
    }
    if (dirtyFields.has('commitSha')) {
      payload.commitSha = draft.commitSha.trim() || null;
      submittedFields.push('commitSha');
    }
    if (dirtyFields.has('branch')) {
      payload.branch = draft.branch.trim() || null;
      submittedFields.push('branch');
    }
    if (dirtyFields.has('url')) {
      payload.url = cleanUrl || null;
      submittedFields.push('url');
    }
    if (dirtyFields.has('healthUrl') && canProbe) {
      payload.healthUrl = cleanHealthUrl || null;
      submittedFields.push('healthUrl');
    }
    if (dirtyFields.has('note')) {
      payload.note = draft.note.trim() || null;
      submittedFields.push('note');
    }
    if (submittedFields.length === 0) return;

    // If the owner changed the zone name, update every stored stage in that scope (including
    // previously removed `not_configured` entries) so reactivating one never resurrects an old name.
    const batch: UpsertDeploymentEnvironmentInput[] = [payload];
    if (dirtyFields.has('zone')) {
      const seenKeys = new Set<DeploymentStageKey>([activeNode.def.key]);
      for (const stored of data.project.deployments ?? []) {
        if (
          !seenKeys.has(stored.key) &&
          getDeploymentStageDef(stored.key).scope === activeNode.def.scope
        ) {
          seenKeys.add(stored.key);
          batch.push({
            key: stored.key,
            zone: nextZoneVal,
            updatedBy: 'owner',
          });
        }
      }
    }

    const session = draftSessionRef.current;
    const saveProjectId = session.projectId;
    const submittedRevs = new Map<keyof StageEditDraft, number>(
      submittedFields.map((f) => [f, session.fieldRevs[f]]),
    );
    const savedLabel = dirtyFields.has('zone')
      ? `${nextZoneVal ?? activeNode.def.defaultZoneLabel} ${activeNode.def.shortLabel}`
      : activeNode.label;
    setFormError(null);
    setSaving(true);
    try {
      const ok = await updateProjectDeployments(saveProjectId, batch);
      if (ok) {
        // Clear ONLY each submitted field in the exact same draft session whose revision has not advanced
        if (draftSessionRef.current === session) {
          for (const [field, rev] of submittedRevs.entries()) {
            if (session.fieldRevs[field] === rev) {
              dirtyFieldsRef.current.delete(field);
            }
          }
          setDirtyFields(new Set(dirtyFieldsRef.current));
        }
        pushToast(`Saved ${savedLabel}`, 'info');
      }
    } finally {
      setSaving(false);
    }
  };

  const isProbingAny = pendingProbeKeys.size > 0;
  const leftControls = (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-deployments-probe-all=""
        disabled={layout.summary.probeableCount === 0 || isProbingAny}
        onClick={() => void runProbe()}
        title={
          layout.summary.probeableCount === 0
            ? 'Configure an HTTPS health URL on any active Remote or Cloud stage to run live checks'
            : `Check ${layout.summary.probeableCount} configured ${layout.summary.probeableCount === 1 ? 'stage' : 'stages'}`
        }
        className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold transition hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
        style={{ borderColor: 'var(--line-control)', background: 'var(--bg)', color: 'var(--ink)' }}
      >
        {isProbingAny ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>Check health</span>
      </button>

      {layout.availableToAdd.length > 0 && (
        <select
          aria-label="Add deployment stage"
          data-deployments-add-stage=""
          value=""
          disabled={addingStage || saving}
          onChange={(e) => {
            const key = e.target.value as DeploymentStageKey;
            if (key) void handleAddStage(key);
          }}
          className="h-ctl-sm cursor-pointer rounded-ctl border px-2 text-small font-semibold transition hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
          style={{ borderColor: 'var(--line-control)', background: 'var(--bg)', color: 'var(--ink)' }}
        >
          <option value="">+ Add stage…</option>
          {layout.availableToAdd.map((def) => {
            const zoneLabel = layout.zoneLabels[def.scope] ?? def.defaultZoneLabel;
            return (
              <option key={def.key} value={def.key}>
                {zoneLabel} {def.shortLabel}
              </option>
            );
          })}
        </select>
      )}
    </div>
  );

  const summaryParts: string[] = [];
  if (layout.summary.activeCount > 0) {
    summaryParts.push(
      `${layout.summary.activeCount} active ${layout.summary.activeCount === 1 ? 'stage' : 'stages'}`,
    );
  }
  if (layout.summary.plannedCount > 0) {
    summaryParts.push(`${layout.summary.plannedCount} planned`);
  }
  if (layout.summary.productionVersion || layout.summary.productionSha) {
    const prodTag = [
      layout.summary.productionVersion,
      shortCommitSha(layout.summary.productionSha),
    ]
      .filter(Boolean)
      .join(' · ');
    const prodPrefix = layout.summary.productionZoneLabel
      ? `${layout.summary.productionZoneLabel} Production`
      : 'Production';
    summaryParts.push(`${prodPrefix} ${prodTag}`);
  }
  if (layout.summary.driftCount > 0) {
    summaryParts.push(
      `${layout.summary.driftCount} ${layout.summary.driftCount === 1 ? 'stage differs' : 'stages differ'} from prod`,
    );
  } else if (layout.summary.allActiveInSync) {
    summaryParts.push('All active stages in sync');
  }

  return (
    <>
      {bar.left && createPortal(leftControls, bar.left)}
      {bar.right &&
        createPortal(
          <ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />,
          bar.right,
        )}

      <div
        ref={containerRef}
        onKeyDown={onContainerKeyDown}
        className="relative flex min-w-0 flex-1 flex-col"
        style={{ height: fullScreen ? '100%' : box.height, backgroundColor: 'var(--bg)' }}
      >
        <div
          ref={viewportRef}
          tabIndex={0}
          role="region"
          aria-label="Deployment stages graph"
          data-deployments-graph=""
          onKeyDown={onViewportKeyDown}
          onPointerDown={camera.pointer.onPointerDown}
          onPointerMove={camera.pointer.onPointerMove}
          onPointerUp={camera.pointer.onPointerUp}
          onPointerCancel={camera.pointer.onPointerCancel}
          onClick={onViewportClick}
          className="relative min-h-0 flex-1 cursor-grab select-none overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[var(--accent)] active:cursor-grabbing"
          style={{ backgroundColor: 'var(--bg)' }}
        >
          {layout.nodes.length === 0 ? (
            <div
              data-deployments-empty=""
              className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
            >
              <div className="space-y-1">
                <p className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
                  No deployment stages tracked yet
                </p>
                <p className="text-small" style={{ color: 'var(--mute)' }}>
                  Add only the environments this project uses — Local, Remote hosts, or future Cloud plans.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {QUICK_STARTER_KEYS.map((key) => {
                  const def = getDeploymentStageDef(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      data-deployments-quick-add={key}
                      disabled={addingStage || saving}
                      onClick={() => void handleAddStage(key)}
                      className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold transition hover:border-[var(--ink)] disabled:opacity-45"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--card)',
                        color: 'var(--ink)',
                      }}
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      {def.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div
              className="map-plane absolute left-0 top-0 select-none"
              style={{
                width: layout.width,
                height: layout.height,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
                transformOrigin: '0 0',
              }}
            >
              {/* Top summary line */}
              {layout.zones[0] && (
                <div
                  data-deployments-summary=""
                  className="tabular pointer-events-none absolute truncate text-small font-semibold"
                  style={{
                    left: layout.zones[0].box.x,
                    top: layout.summaryY,
                    width: layout.width - layout.zones[0].box.x * 2,
                    color: 'var(--mute)',
                  }}
                >
                  {summaryParts.join(' · ')}
                </div>
              )}

              {/* Open Swiss zone bands (Local / Remote-or-custom / Cloud) */}
              {layout.zones.map((zone) => (
                <div
                  key={zone.scope}
                  data-deployment-zone={zone.scope}
                  data-zone-planned={zone.isPlannedOnly ? 'true' : undefined}
                  className="pointer-events-none absolute border-t"
                  style={{
                    left: zone.box.x,
                    top: zone.box.y,
                    width: zone.box.w,
                    height: zone.box.h,
                    borderColor: zone.isPlannedOnly ? 'var(--line-control)' : 'var(--line-strong)',
                    borderTopStyle: zone.isPlannedOnly ? 'dashed' : 'solid',
                    background: zone.scope === 'remote' ? 'var(--surface-2)' : 'transparent',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2">
                    <span className="ph-heading">{zone.label}</span>
                    {zone.isPlannedOnly && (
                      <span className="text-small" style={{ color: 'var(--faint)' }}>
                        Future plan
                      </span>
                    )}
                  </div>
                </div>
              ))}

              {/* SVG Promotion Pipeline Arrows */}
              <svg
                width={layout.width}
                height={layout.height}
                className="pointer-events-none absolute left-0 top-0 overflow-visible"
                data-deployments-edges=""
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id="dep-arrow-synced"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8 z" style={{ fill: 'var(--ink)' }} />
                  </marker>
                  <marker
                    id="dep-arrow-promote"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8 z" style={{ fill: 'var(--accent)' }} />
                  </marker>
                  <marker
                    id="dep-arrow-inactive"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8 z" style={{ fill: 'var(--line-control)' }} />
                  </marker>
                </defs>
                {layout.edges.map((edge) => {
                  const stroke =
                    edge.kind === 'promote'
                      ? 'var(--accent)'
                      : edge.kind === 'synced'
                        ? 'var(--ink)'
                        : 'var(--line-control)';
                  const midX = Math.round((edge.x1 + edge.x2) / 2);
                  return (
                    <g
                      key={`${edge.from}->${edge.to}`}
                      data-deployment-edge={`${edge.from}:${edge.to}`}
                      data-edge-kind={edge.kind}
                    >
                      <line
                        x1={edge.x1 + 2}
                        y1={edge.y1}
                        x2={edge.x2 - 4}
                        y2={edge.y2}
                        stroke={stroke}
                        strokeWidth={edge.kind === 'inactive' ? 1.25 : 2}
                        strokeDasharray={edge.kind === 'inactive' ? '4 3' : undefined}
                        markerEnd={`url(#dep-arrow-${edge.kind})`}
                      />
                      {edge.label && (
                        <text
                          x={midX}
                          y={edge.y1 - 8}
                          textAnchor="middle"
                          fill="var(--accent)"
                          className="text-small font-semibold"
                        >
                          {edge.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* Active & Planned Deployment Stage Cards (Swiss ph-map-card) */}
              {layout.nodes.map((node) => {
                const meta = STATUS_META[node.status];
                const isSelected = activeKey === node.def.key;
                const isPlanned = node.status === 'planned';
                const shortSha = shortCommitSha(node.commitSha);
                const stamp = formatRelativeStamp(node.checkedAt ?? node.deployedAt ?? node.updatedAt);
                const envUpdatedAfterSince = Boolean(
                  changed.since &&
                    node.updatedAt &&
                    Date.parse(node.updatedAt) > Date.parse(changed.since),
                );
                const dimmed = Boolean(onlyChanged && changed.since && !envUpdatedAfterSince);
                const cardNote = node.probeNote ?? node.note;
                return (
                  <button
                    key={node.def.key}
                    type="button"
                    data-deployment-card={node.def.key}
                    data-deployment-status={node.status}
                    data-deployment-drift={node.drift}
                    data-map-card=""
                    aria-pressed={isSelected}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (e.detail > 0 && camera.dragged()) return;
                      openStageInspector(node);
                    }}
                    className="ph-map-card absolute flex cursor-pointer flex-col justify-between px-3 py-2.5 text-left transition hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      left: node.box.x,
                      top: node.box.y,
                      width: node.box.w,
                      height: node.box.h,
                      borderColor: isSelected ? 'var(--accent)' : meta.stripe,
                      borderTopStyle: isPlanned && !isSelected ? 'dashed' : 'solid',
                      background: 'var(--card)',
                      opacity: dimmed ? 0.32 : 1,
                    }}
                  >
                    {/* Card Header: Stage name + quiet Swiss status word */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="truncate text-body font-bold"
                          style={{ color: 'var(--ink)' }}
                          title={node.label}
                        >
                          {node.def.shortLabel}
                        </span>
                        <span
                          data-deployment-status-badge={node.status}
                          className="ph-status shrink-0"
                          style={{ color: meta.fg }}
                        >
                          {meta.label}
                        </span>
                      </div>

                      {/* Version + Commit SHA (or Planned target) */}
                      <div className="space-y-1">
                        <div
                          data-deployment-version=""
                          className="tabular truncate text-lead font-bold leading-tight"
                          style={{
                            color: node.version
                              ? 'var(--ink)'
                              : isPlanned
                                ? 'var(--mute)'
                                : 'var(--faint)',
                          }}
                          title={node.version ?? (isPlanned ? 'Future plan' : 'No version reported')}
                        >
                          {node.version ?? (isPlanned ? 'Future plan' : '—')}
                        </div>
                        {(!isPlanned || shortSha || node.branch) && (
                          <div
                            className="tabular flex items-center gap-2 text-small"
                            style={{ color: 'var(--mute)' }}
                          >
                            {shortSha ? (
                              <span
                                data-deployment-sha=""
                                className="shrink-0 font-semibold"
                                title={node.commitSha ?? undefined}
                              >
                                {shortSha}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--faint)' }}>No commit</span>
                            )}
                            {node.branch && (
                              <span className="min-w-0 truncate" title={node.branch}>
                                {node.branch}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Drift / Sync State + Probe diagnostic or Note */}
                      <div className="space-y-0.5">
                        {node.drift === 'baseline' && (
                          <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                            Live baseline
                          </span>
                        )}
                        {node.drift === 'in_sync' && (
                          <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                            In sync with prod
                          </span>
                        )}
                        {node.drift === 'differs' && (
                          <span className="block text-small font-semibold" style={{ color: 'var(--accent)' }}>
                            Differs from prod
                          </span>
                        )}
                        {node.probeNote ? (
                          <span
                            className="block truncate text-small"
                            style={{ color: node.status === 'down' ? 'var(--danger)' : 'var(--warn)' }}
                            title={node.probeNote}
                          >
                            {node.probeNote}
                          </span>
                        ) : node.drift === 'none' && cardNote ? (
                          <span
                            className="block truncate text-small"
                            style={{ color: node.status === 'down' ? 'var(--danger)' : 'var(--mute)' }}
                            title={cardNote}
                          >
                            {cardNote}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Card Footer: Hostname + Updated time */}
                    <div
                      className="tabular flex items-center justify-between gap-2 border-t pt-2 text-small"
                      style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
                    >
                      <span
                        className="min-w-0 truncate"
                        title={
                          node.healthUrl && isProbeableDeploymentScope(node.def.scope)
                            ? `${node.url ?? node.hostLabel ?? node.zoneLabel} · Health check: ${node.healthUrl}`
                            : (node.url ?? undefined)
                        }
                      >
                        {node.hostLabel ?? (isPlanned ? 'Planned target' : node.zoneLabel)}
                      </span>
                      {stamp && <span className="shrink-0">{stamp}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Fixed quiet legend footer outside the transformed canvas */}
        <div
          data-deployments-legend=""
          className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-1.5 text-small"
          style={{ borderColor: 'var(--line)', background: 'var(--card)', color: 'var(--mute)' }}
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2" style={{ background: 'var(--ink)' }} />
            Healthy
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2" style={{ background: 'var(--accent)' }} />
            Deploying / Differs
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2" style={{ background: 'var(--warn)' }} />
            Degraded
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2" style={{ background: 'var(--danger)' }} />
            Down
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2" style={{ background: 'var(--line-control)' }} />
            Stopped / Planned
          </span>
        </div>

        {/* Right-hand Deployment Stage Inspector & Inline Editor */}
        {activeNode && draft && (
          <aside
            aria-label={`Deployment stage: ${activeNode.label}`}
            data-deployment-panel={activeNode.def.key}
            className="absolute inset-y-0 right-0 z-20 flex flex-col border-l"
            style={{ width: PANEL_W, borderColor: 'var(--line)', background: 'var(--card)' }}
          >
            <div
              className="flex shrink-0 items-start justify-between gap-2 border-b px-4 py-3"
              style={{ borderColor: 'var(--line)' }}
            >
              <div className="min-w-0">
                <div className="mb-0.5 text-small" style={{ color: 'var(--mute)' }}>
                  {activeNode.zoneLabel} environment
                  {activeNode.updatedBy && ` · ${activeNode.updatedBy}`}
                </div>
                <h3 className="truncate text-lead font-bold">{activeNode.label}</h3>
              </div>
              <button
                type="button"
                onClick={() => closeInspector(true)}
                aria-label="Close deployment details"
                title="Close"
                className={ICON_BTN}
                style={{ color: 'var(--mute)' }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="ph-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
              {/* Quick external URL + Live single-stage probe action */}
              <div className="flex flex-wrap items-center gap-2">
                {activeNode.url && isSafeDeploymentUrl(activeNode.url) && (
                  <a
                    href={activeNode.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-ctl-sm items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold no-underline transition hover:border-[var(--accent)]"
                    style={{
                      borderColor: 'var(--line-control)',
                      background: 'var(--bg)',
                      color: 'var(--ink)',
                    }}
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    Open {activeNode.hostLabel ?? 'URL'}
                  </a>
                )}
                {isProbeableDeploymentScope(activeNode.def.scope) &&
                  activeNode.status !== 'planned' &&
                  activeNode.healthUrl && (
                    <button
                      type="button"
                      data-deployment-probe-one={activeNode.def.key}
                      disabled={pendingProbeKeys.has(activeNode.def.key)}
                      onClick={() => void runProbe([activeNode.def.key])}
                      className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold transition hover:border-[var(--ink)] disabled:opacity-50"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                      }}
                    >
                      {pendingProbeKeys.has(activeNode.def.key) ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      )}
                      Check health now
                    </button>
                  )}
              </div>

              {(activeNode.checkedAt || activeNode.probeNote) && (
                <div className="space-y-0.5 text-small">
                  {activeNode.checkedAt && (
                    <div className="tabular" style={{ color: 'var(--mute)' }}>
                      Last health check: {formatRelativeStamp(activeNode.checkedAt)}
                    </div>
                  )}
                  {activeNode.probeNote && (
                    <div
                      data-deployment-probe-note=""
                      style={{
                        color: activeNode.status === 'down' ? 'var(--danger)' : 'var(--warn)',
                      }}
                    >
                      Probe diagnostic: {activeNode.probeNote}
                    </div>
                  )}
                </div>
              )}

              {/* Inline Owner Edit Form */}
              <form onSubmit={(e) => void handleSaveDraft(e)} className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                    Zone label
                  </span>
                  <input
                    type="text"
                    data-dep-field="zone"
                    value={draft.zone}
                    onChange={(e) => updateDraftField('zone', e.target.value)}
                    placeholder={activeNode.def.defaultZoneLabel}
                    maxLength={40}
                    className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      borderColor: 'var(--line-control)',
                      background: 'var(--bg)',
                      color: 'var(--ink)',
                    }}
                  />
                  <span className="block text-small" style={{ color: 'var(--faint)' }}>
                    Shared name for all stages in this group. Leave blank for {activeNode.def.defaultZoneLabel}.
                  </span>
                </label>

                <label className="block space-y-1">
                  <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                    Status
                  </span>
                  <select
                    data-dep-field="status"
                    value={draft.status}
                    onChange={(e) =>
                      updateDraftField('status', e.target.value as DeploymentStatus)
                    }
                    className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      borderColor: 'var(--line-control)',
                      background: 'var(--bg)',
                      color: 'var(--ink)',
                    }}
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                      Version
                    </span>
                    <input
                      type="text"
                      data-dep-field="version"
                      value={draft.version}
                      onChange={(e) => updateDraftField('version', e.target.value)}
                      placeholder="v0.3.0"
                      maxLength={60}
                      className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                      }}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                      Commit SHA
                    </span>
                    <input
                      type="text"
                      data-dep-field="commitSha"
                      value={draft.commitSha}
                      onChange={(e) => updateDraftField('commitSha', e.target.value)}
                      placeholder="3c84aac"
                      maxLength={64}
                      className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                      }}
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                    Branch
                  </span>
                  <input
                    type="text"
                    data-dep-field="branch"
                    value={draft.branch}
                    onChange={(e) => updateDraftField('branch', e.target.value)}
                    placeholder="main"
                    maxLength={120}
                    className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      borderColor: 'var(--line-control)',
                      background: 'var(--bg)',
                      color: 'var(--ink)',
                    }}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                    App URL
                  </span>
                  <input
                    type="url"
                    data-dep-field="url"
                    value={draft.url}
                    onChange={(e) => updateDraftField('url', e.target.value)}
                    placeholder={
                      activeNode.def.scope === 'local'
                        ? 'http://127.0.0.1:4310'
                        : 'https://app.example.com'
                    }
                    maxLength={500}
                    className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      borderColor: 'var(--line-control)',
                      background: 'var(--bg)',
                      color: 'var(--ink)',
                    }}
                  />
                </label>

                {isProbeableDeploymentScope(activeNode.def.scope) && (
                  <label className="block space-y-1">
                    <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                      Health URL (HTTPS JSON)
                    </span>
                    <input
                      type="url"
                      data-dep-field="healthUrl"
                      value={draft.healthUrl}
                      onChange={(e) => updateDraftField('healthUrl', e.target.value)}
                      placeholder="https://app.example.com/api/health"
                      maxLength={500}
                      className="h-ctl w-full rounded-ctl border px-2 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                      }}
                    />
                    <span className="block text-small" style={{ color: 'var(--faint)' }}>
                      Reads status, version, and commitSha when you click Check health.
                    </span>
                  </label>
                )}

                <label className="block space-y-1">
                  <span className="text-small font-semibold" style={{ color: 'var(--mute)' }}>
                    Note
                  </span>
                  <textarea
                    data-dep-field="note"
                    rows={2}
                    value={draft.note}
                    onChange={(e) => updateDraftField('note', e.target.value)}
                    placeholder="Optional release note or future plan context"
                    maxLength={280}
                    className="w-full rounded-ctl border px-2 py-1.5 text-body focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      borderColor: 'var(--line-control)',
                      background: 'var(--bg)',
                      color: 'var(--ink)',
                    }}
                  />
                </label>

                {formError && (
                  <p role="alert" className="text-small font-semibold" style={{ color: 'var(--danger)' }}>
                    {formError}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    data-dep-remove=""
                    disabled={saving || addingStage}
                    onClick={() => void handleRemoveStage()}
                    className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl px-2 text-small font-semibold transition hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    Remove
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const revs = draftSessionRef.current.fieldRevs;
                        (Object.keys(revs) as Array<keyof StageEditDraft>).forEach((f) => {
                          revs[f] += 1;
                        });
                        dirtyFieldsRef.current = new Set();
                        setDraft(draftFromNode(activeNode));
                        setDirtyFields(new Set());
                        setFormError(null);
                      }}
                      className="h-ctl-sm cursor-pointer rounded-ctl px-2.5 text-small font-semibold"
                      style={{ color: 'var(--mute)' }}
                    >
                      Reset
                    </button>
                    <button
                      type="submit"
                      data-dep-save=""
                      disabled={saving || addingStage || dirtyFields.size === 0}
                      className="h-ctl-sm cursor-pointer rounded-ctl px-3 text-small font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                      style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                    >
                      {saving ? 'Saving…' : 'Save stage'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </aside>
        )}
      </div>
    </>
  );
}
