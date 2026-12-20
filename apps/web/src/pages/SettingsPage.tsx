import { useEffect, useState, type ReactNode } from 'react';
import {
  Archive,
  ArrowRight,
  AtSign,
  Bell,
  BellOff,
  BellRing,
  Bookmark,
  CalendarDays,
  Check,
  Database,
  Download,
  Eye,
  EyeOff,
  Fingerprint,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  Plug,
  Plus,
  RotateCcw,
  Sun,
  Tag,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  BUILTIN_AGENT_HANDLES,
  MentionGroupSchema,
  parseAgentIdentity,
  type MentionGroup,
  type WorkspaceReviewMode,
} from '@pharos/schema';
import { agentName } from '../lib/askTargets';
import { agentsInWorkspace, type AgentSeen } from '../lib/people';
import { ConnectAgent, useMcpAddress } from '../components/FirstRunPanel';
import { CONNECTION_WORD, ConnectionDot } from '../components/Marks';
import { CopyValueButton, LoadSign, MorePage, MoreRow, MoreSection } from '../components/MorePage';
import {
  ALERT_POSITIONS,
  ALERT_POSITION_LABELS,
  browserNotificationSupport,
  requestBrowserNotificationPermission,
  setBrowserNotificationsEnabled,
  useAlertPrefs,
  type AlertPosition,
} from '../lib/liveAlerts';
import { PHAROS_PLUGINS, usePluginPrefs } from '../lib/plugins';
import {
  browserSupportsPasskeys,
  deletePasskey,
  fetchPasskeys,
  registerPasskey,
  renamePasskey,
  suggestPasskeyLabel,
  type PasskeySummary,
} from '../lib/passkeys';
import {
  REVIEW_MODES,
  REVIEW_MODE_HINTS,
  REVIEW_MODE_LABELS,
  REVIEW_MODE_READ_ONLY_HINT,
  refreshReviewMode,
  saveReviewMode,
  useReviewMode,
} from '../lib/reviewMode';
import { formatClaimTime, formatRelativeTime } from '../lib/theme';
import { signOutOwner, useAuthSession, useServerHealth, type AuthSessionInfo } from '../lib/serverInfo';
import { useWorkspace } from '../state/workspace';

const LOCAL_AGENT_LABELS: Readonly<Record<string, string>> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
};

function formatLocalAgentName(slug: string): string {
  return LOCAL_AGENT_LABELS[slug.toLowerCase()] ?? slug;
}

interface PharosDesktopRuntimeBadge {
  readonly isDesktop?: boolean;
  readonly platform?: string;
  readonly versions?: {
    readonly electron?: string | null;
    readonly node?: string | null;
    readonly chrome?: string | null;
  };
}

function readDesktopBadge(): PharosDesktopRuntimeBadge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as Window & { pharosDesktop?: unknown }).pharosDesktop;
  if (!candidate || typeof candidate !== 'object') return null;
  const badge = candidate as PharosDesktopRuntimeBadge;
  return badge.isDesktop === true ? badge : null;
}

function MentionGroupsSection({
  groups,
  loaded,
  onSave,
  workspaceAgents,
}: {
  groups: readonly MentionGroup[];
  loaded: boolean;
  onSave: (next: MentionGroup[]) => Promise<boolean>;
  workspaceAgents: readonly AgentSeen[];
}) {
  const normalizeMemberKey = (raw: string): string => {
    const clean = raw.trim().toLowerCase();
    if (!clean) return '';
    const parsed = parseAgentIdentity(clean);
    return parsed.baseHandle || clean;
  };
  const quickAgents: Array<{ key: string; value: string; label: string }> = (() => {
    const out: Array<{ key: string; value: string; label: string }> = BUILTIN_AGENT_HANDLES.map(
      (h) => ({
        key: normalizeMemberKey(h),
        value: h,
        label: agentName(h),
      }),
    );
    const seen = new Set<string>(out.map((a) => a.key));
    for (const a of workspaceAgents) {
      const val = a.target || a.handle;
      const key = normalizeMemberKey(val);
      if (!val || !key || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, value: val, label: a.name });
    }
    return out;
  })();
  const quickByKey = new Map(quickAgents.map((a) => [a.key, a.value]));
  const [editingHandle, setEditingHandle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [handle, setHandle] = useState('');
  const [label, setLabel] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>(['claude', 'codex']);
  const [extraMembers, setExtraMembers] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const resetForm = () => {
    setCreating(false);
    setEditingHandle(null);
    setHandle('');
    setLabel('');
    setSelectedKeys(['claude', 'codex']);
    setExtraMembers('');
    setError(null);
  };

  const openCreate = () => {
    setEditingHandle(null);
    setHandle('');
    setLabel('');
    setSelectedKeys(['claude', 'codex']);
    setExtraMembers('');
    setError(null);
    setCreating(true);
  };

  const openEdit = (g: MentionGroup) => {
    const quickSelectedKeys: string[] = [];
    const seenQuick = new Set<string>();
    const extras: string[] = [];
    const seenExtras = new Set<string>();
    for (const raw of g.members) {
      const key = normalizeMemberKey(raw);
      if (!key) continue;
      if (quickByKey.has(key)) {
        if (!seenQuick.has(key)) {
          seenQuick.add(key);
          quickSelectedKeys.push(key);
        }
      } else if (!seenExtras.has(key)) {
        seenExtras.add(key);
        extras.push(raw.trim());
      }
    }
    setCreating(false);
    setEditingHandle(g.handle);
    setHandle(g.handle);
    setLabel(g.label);
    setSelectedKeys(quickSelectedKeys);
    setExtraMembers(extras.join(', '));
    setError(null);
  };

  const toggleAgentKey = (key: string) => {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const submitForm = async () => {
    if (saving || !loaded) return;
    const extras = extraMembers
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const members: string[] = [];
    const seenKeys = new Set<string>();
    for (const key of selectedKeys) {
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      members.push(quickByKey.get(key) ?? key);
    }
    for (const raw of extras) {
      const key = normalizeMemberKey(raw);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      members.push(raw);
    }
    const cleanHandle = handle.trim().replace(/^@+/, '').toLowerCase();
    const cleanLabel =
      label.trim() || (cleanHandle ? cleanHandle[0]!.toUpperCase() + cleanHandle.slice(1) : '');
    const parsed = MentionGroupSchema.safeParse({
      handle: cleanHandle,
      label: cleanLabel,
      members,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Invalid group details.');
      return;
    }
    const duplicate = groups.some(
      (g) => g.handle === parsed.data.handle && g.handle !== editingHandle,
    );
    if (duplicate) {
      setError(`@${parsed.data.handle} already exists.`);
      return;
    }
    const next = editingHandle
      ? groups.map((g) => (g.handle === editingHandle ? parsed.data : g))
      : [...groups, parsed.data];
    setSaving(true);
    setError(null);
    try {
      const ok = await onSave(next);
      if (ok) resetForm();
    } finally {
      setSaving(false);
    }
  };

  const removeGroup = async (targetHandle: string) => {
    if (saving || !loaded) return;
    setSaving(true);
    try {
      const ok = await onSave(groups.filter((g) => g.handle !== targetHandle));
      if (ok && editingHandle === targetHandle) resetForm();
    } finally {
      setSaving(false);
    }
  };

  const displayedQuickAgents = (() => {
    const out = [...quickAgents];
    const shown = new Set(out.map((a) => a.key));
    for (const key of selectedKeys) {
      if (!key || shown.has(key)) continue;
      shown.add(key);
      out.push({ key, value: key, label: agentName(key) });
    }
    return out;
  })();

  const formOpen = creating || editingHandle !== null;

  return (
    <MoreSection
      id="mention-groups"
      title="Mention groups"
      side={
        !formOpen ? (
          <button
            type="button"
            disabled={!loaded}
            onClick={openCreate}
            data-mention-group-add=""
            title={loaded ? 'Create a custom @group tag' : 'Loading mention groups…'}
            aria-label="Add mention group"
            className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-semibold transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            style={{ borderColor: 'var(--line)', color: 'var(--ink)', background: 'var(--card)' }}
          >
            <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Add group</span>
          </button>
        ) : undefined
      }
    >
      <MoreRow
        icon={<AtSign className="h-4 w-4" />}
        label="Built-in @tags"
        value="@all (every agent) · @reviewers (task reviewers) · @assignee (task worker)"
        dataAttrs={{ 'data-setting': 'builtin-mentions' }}
      />
      {groups.map((g) => (
        <MoreRow
          key={g.handle}
          icon={<Users className="h-4 w-4" />}
          label={`@${g.handle}`}
          value={`${g.label} · ${g.members.map(agentName).join(', ')}`}
          dataAttrs={{ 'data-mention-group-row': g.handle }}
          actions={
            <>
              <button
                type="button"
                disabled={saving || !loaded}
                onClick={() => openEdit(g)}
                title={`Edit @${g.handle}`}
                aria-label={`Edit @${g.handle}`}
                data-mention-group-edit={g.handle}
                className="ph-icon-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={saving || !loaded}
                onClick={() => void removeGroup(g.handle)}
                title={`Remove @${g.handle}`}
                aria-label={`Remove @${g.handle}`}
                data-mention-group-delete={g.handle}
                className="ph-icon-btn hover:!text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          }
        />
      ))}
      {!loaded && (
        <div className="py-2.5 text-small" style={{ color: 'var(--mute)' }} data-mention-groups-loading="">
          Loading mention groups…
        </div>
      )}
      {loaded && groups.length === 0 && !formOpen && (
        <div className="py-2.5 text-small" style={{ color: 'var(--mute)' }}>
          No custom groups yet. Add groups like <code>@backend</code> or <code>@design</code> to tag multiple agents in one mention. Comments without any <code>@tag</code> stay quiet plain notes.
        </div>
      )}
      {formOpen && (
        <div
          data-mention-group-form=""
          className="my-2.5 space-y-2.5 rounded-box border p-3"
          style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-small">
              <span style={{ color: 'var(--mute)' }}>Tag handle</span>
              <div
                className="flex items-center rounded-ctl border px-2"
                style={{ borderColor: 'var(--line-control)', background: 'var(--card)' }}
              >
                <span className="text-small" style={{ color: 'var(--mute)' }}>
                  @
                </span>
                <input
                  type="text"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="backend"
                  aria-label="Group tag handle"
                  data-mention-group-handle=""
                  className="h-ctl-sm w-full bg-transparent px-1 text-body outline-none"
                  style={{ color: 'var(--ink)' }}
                />
              </div>
            </label>
            <label className="space-y-1 text-small">
              <span style={{ color: 'var(--mute)' }}>Display label</span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Backend"
                aria-label="Group display label"
                data-mention-group-label=""
                className="h-ctl-sm w-full rounded-ctl border px-2 text-body outline-none focus:border-[var(--accent)]"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
          </div>
          <div className="space-y-1.5">
            <div className="text-small" style={{ color: 'var(--mute)' }}>
              Members
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {displayedQuickAgents.map((agent) => {
                const on = selectedKeys.includes(agent.key);
                return (
                  <button
                    key={agent.key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleAgentKey(agent.key)}
                    title={`${on ? 'Remove' : 'Include'} ${agent.label}`}
                    data-mention-member-toggle={agent.key}
                    className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold transition"
                    style={{
                      borderColor: on ? 'var(--accent)' : 'var(--line)',
                      background: on ? 'var(--accent-soft)' : 'var(--card)',
                      color: on ? 'var(--accent)' : 'var(--mute)',
                    }}
                  >
                    {on && <Check className="h-3 w-3 shrink-0" aria-hidden="true" />}
                    <span>{agent.label}</span>
                  </button>
                );
              })}
              <input
                type="text"
                value={extraMembers}
                onChange={(e) => setExtraMembers(e.target.value)}
                placeholder="Other names (comma-separated)"
                aria-label="Other group members"
                data-mention-group-extras=""
                className="h-ctl-sm min-w-44 flex-1 rounded-ctl border px-2 text-small outline-none focus:border-[var(--accent)]"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </div>
          </div>
          {error && (
            <div className="text-small" style={{ color: 'var(--danger)' }} role="alert">
              {error}
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={saving}
              onClick={resetForm}
              title="Cancel"
              aria-label="Cancel group edit"
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small"
              style={{ borderColor: 'var(--line)', color: 'var(--mute)', background: 'var(--card)' }}
            >
              <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void submitForm()}
              title="Save mention group"
              aria-label="Save mention group"
              data-mention-group-save=""
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold"
              style={{
                borderColor: 'var(--accent)',
                background: 'var(--accent)',
                color: 'var(--card)',
              }}
            >
              <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{editingHandle ? 'Update group' : 'Save group'}</span>
            </button>
          </div>
        </div>
      )}
    </MoreSection>
  );
}

function SecuritySignInSection({
  authSession,
  pushToast,
}: {
  authSession: AuthSessionInfo;
  pushToast: (text: string, tone?: 'ok' | 'info') => void;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [loadingPasskeys, setLoadingPasskeys] = useState(true);
  const [serverSupported, setServerSupported] = useState(false);
  const [unsupportedReason, setUnsupportedReason] = useState<string | undefined>();
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState(() => suggestPasskeyLabel());
  const [confirmAccessKey, setConfirmAccessKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const browserSupported = browserSupportsPasskeys();

  useEffect(() => {
    const controller = new AbortController();
    setLoadingPasskeys(true);
    void fetchPasskeys(controller.signal)
      .then((res) => {
        setServerSupported(res.supported);
        setUnsupportedReason(res.reason);
        setPasskeys(res.passkeys);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setServerSupported(false);
          setUnsupportedReason('Could not check passkey support on this server.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingPasskeys(false);
      });
    return () => controller.abort();
  }, []);

  const canRegister = !loadingPasskeys && serverSupported && browserSupported;

  const handleRegister = async () => {
    if (busy || !canRegister) return;
    setBusy(true);
    setError(null);
    try {
      const created = await registerPasskey(newLabel, confirmAccessKey);
      setPasskeys((prev) => [created, ...prev]);
      setAdding(false);
      setNewLabel(suggestPasskeyLabel());
      setConfirmAccessKey('');
      pushToast(`Passkey "${created.label}" added`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passkey registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (id: string) => {
    const clean = renameDraft.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await renamePasskey(id, clean);
      setPasskeys((prev) => prev.map((pk) => (pk.id === id ? updated : pk)));
      setRenamingId(null);
      setRenameDraft('');
      pushToast('Passkey renamed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename passkey.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (pk: PasskeySummary) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deletePasskey(pk.id);
      setPasskeys((prev) => prev.filter((item) => item.id !== pk.id));
      if (renamingId === pk.id) {
        setRenamingId(null);
        setRenameDraft('');
      }
      if (confirmDeleteId === pk.id) setConfirmDeleteId(null);
      pushToast(`Removed passkey "${pk.label}"`, 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove passkey.');
    } finally {
      setBusy(false);
    }
  };

  const passkeyStatusText = loadingPasskeys
    ? 'Checking passkey support…'
    : !browserSupported
      ? 'This browser does not support WebAuthn passkeys'
      : !serverSupported
        ? (unsupportedReason ?? 'Passkeys require localhost or an HTTPS domain')
        : passkeys.length === 0
          ? 'No passkeys yet — register Touch ID, Face ID, or a security key'
          : `${passkeys.length} ${passkeys.length === 1 ? 'passkey' : 'passkeys'} registered`;

  return (
    <MoreSection id="security" title="Security & sign-in">
      <MoreRow
        icon={<KeyRound className="h-4 w-4" />}
        label="Browser session"
        value={
          authSession.authenticatedVia === 'cookie'
            ? 'Signed in with browser session cookie'
            : 'Signed in with HTTP header credentials (close browser to clear)'
        }
        dataAttrs={{ 'data-setting': 'auth-session' }}
        actions={
          authSession.authenticatedVia === 'cookie' ? (
            <button
              type="button"
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                void signOutOwner()
                  .then((ok) => {
                    if (!ok) pushToast('Could not sign out — check connection', 'info');
                  })
                  .finally(() => setSigningOut(false));
              }}
              data-sign-out-btn=""
              title="Sign out of this browser"
              aria-label="Sign out of this browser"
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold transition hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                borderColor: 'var(--line-strong)',
                color: 'var(--ink)',
                background: 'var(--card)',
              }}
            >
              <LogOut className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          ) : undefined
        }
      />

      <MoreRow
        icon={<Fingerprint className="h-4 w-4" />}
        label="Passkeys"
        value={passkeyStatusText}
        dataAttrs={{ 'data-setting': 'passkeys' }}
        actions={
          canRegister && !adding ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setNewLabel(suggestPasskeyLabel());
                setConfirmAccessKey('');
                setAdding(true);
              }}
              data-passkey-add=""
              title="Register Touch ID, Face ID, or a hardware passkey"
              aria-label="Add passkey"
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                borderColor: 'var(--line)',
                color: 'var(--ink)',
                background: 'var(--card)',
              }}
            >
              <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Add passkey</span>
            </button>
          ) : undefined
        }
      />

      {adding && (
        <div
          data-passkey-form=""
          className="my-2.5 space-y-2.5 rounded-box border p-3"
          style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block space-y-1 text-small">
              <span style={{ color: 'var(--mute)' }}>Device label</span>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                maxLength={60}
                placeholder="Mac Touch ID"
                aria-label="Passkey device label"
                data-passkey-label-input=""
                className="h-ctl-sm w-full rounded-ctl border px-2 text-body outline-none focus:border-[var(--accent)]"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
            <label className="block space-y-1 text-small">
              <span style={{ color: 'var(--mute)' }}>Confirm workspace access key</span>
              <input
                type="password"
                value={confirmAccessKey}
                onChange={(e) => setConfirmAccessKey(e.target.value)}
                autoComplete="current-password"
                placeholder="Paste your access key"
                aria-label="Confirm workspace access key"
                data-passkey-confirm-key=""
                className="h-ctl-sm w-full rounded-ctl border px-2 text-body outline-none focus:border-[var(--accent)]"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
          </div>
          {error && (
            <div className="text-small" style={{ color: 'var(--danger)' }} role="alert">
              {error}
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setConfirmAccessKey('');
                setError(null);
              }}
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold"
              style={{ borderColor: 'var(--line)', color: 'var(--mute)', background: 'var(--card)' }}
            >
              <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              disabled={busy || !confirmAccessKey.trim()}
              onClick={() => void handleRegister()}
              data-passkey-register-submit=""
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-small font-semibold disabled:cursor-not-allowed disabled:opacity-50"
              style={{ background: 'var(--ink)', color: 'var(--bg)' }}
            >
              <Fingerprint className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{busy ? 'Waiting for device…' : 'Register with device'}</span>
            </button>
          </div>
        </div>
      )}

      {!adding && error && (
        <div className="py-1.5 text-small" style={{ color: 'var(--danger)' }} role="alert">
          {error}
        </div>
      )}

      {passkeys.map((pk) => {
        const isRenaming = renamingId === pk.id;
        const metaParts = [
          pk.backedUp ? 'Synced' : null,
          `Added ${formatClaimTime(pk.createdAt)}`,
          pk.lastUsedAt ? `Used ${formatRelativeTime(pk.lastUsedAt)}` : 'Never used',
        ].filter(Boolean);
        return (
          <MoreRow
            key={pk.id}
            icon={<Fingerprint className="h-4 w-4" />}
            label={
              isRenaming ? (
                <input
                  type="text"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  maxLength={60}
                  aria-label="Rename passkey"
                  data-passkey-rename-input=""
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRename(pk.id);
                    if (e.key === 'Escape') {
                      setRenamingId(null);
                      setRenameDraft('');
                    }
                  }}
                  className="h-ctl-sm w-full rounded-ctl border px-2 text-body outline-none focus:border-[var(--accent)]"
                  style={{
                    borderColor: 'var(--line-control)',
                    background: 'var(--card)',
                    color: 'var(--ink)',
                  }}
                />
              ) : (
                pk.label
              )
            }
            value={metaParts.join(' · ')}
            dataAttrs={{ 'data-passkey-row': pk.id }}
            actions={
              isRenaming ? (
                <>
                  <button
                    type="button"
                    disabled={busy || !renameDraft.trim()}
                    onClick={() => void handleRename(pk.id)}
                    title="Save passkey name"
                    aria-label="Save passkey name"
                    data-passkey-rename-save=""
                    className="ph-icon-btn"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRenamingId(null);
                      setRenameDraft('');
                    }}
                    title="Cancel rename"
                    aria-label="Cancel rename"
                    className="ph-icon-btn"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </>
              ) : confirmDeleteId === pk.id ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete(pk)}
                    data-passkey-delete-confirm={pk.id}
                    className="inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl border px-2 text-small font-semibold"
                    style={{
                      borderColor: 'var(--danger)',
                      background: 'var(--danger-soft)',
                      color: 'var(--danger)',
                    }}
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDeleteId(null)}
                    title="Cancel removal"
                    aria-label="Cancel removal"
                    className="ph-icon-btn"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmDeleteId(null);
                      setRenamingId(pk.id);
                      setRenameDraft(pk.label);
                      setError(null);
                    }}
                    title={`Rename ${pk.label}`}
                    aria-label={`Rename ${pk.label}`}
                    data-passkey-rename={pk.id}
                    className="ph-icon-btn"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRenamingId(null);
                      setConfirmDeleteId(pk.id);
                    }}
                    title={`Remove ${pk.label}`}
                    aria-label={`Remove ${pk.label}`}
                    data-passkey-delete={pk.id}
                    className="ph-icon-btn hover:!text-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </>
              )
            }
          />
        );
      })}

      <div className="py-2 text-small" style={{ color: 'var(--faint)' }}>
        Your workspace access key always remains active as a recovery fallback. Rotating your access key immediately invalidates all active browser sessions and registered passkeys.
      </div>
    </MoreSection>
  );
}

/**
 * Who a new action task must list as reviewer: at least one independent agent or peer, with the
 * owner optional (Strict), or the owner alone is enough, with peers still accepted (Solo, for a
 * workspace with one assistant). The server stores the choice; this row shows the server's answer
 * and goes back to it when a change does not go through.
 */
function ReviewPolicySection({
  pushToast,
}: {
  pushToast: (text: string, tone?: 'ok' | 'info') => void;
}) {
  const review = useReviewMode();
  useEffect(() => {
    void refreshReviewMode();
  }, []);

  const ready = review.load === 'ready';
  const locked = !ready || !review.writable || review.saving;

  const choose = async (mode: WorkspaceReviewMode) => {
    if (locked || review.reviewMode === mode) return;
    const result = await saveReviewMode(mode);
    if (!result.ok && result.message) pushToast(result.message, 'info');
  };

  const modeButton = (mode: WorkspaceReviewMode) => {
    const on = ready && review.reviewMode === mode;
    const label =
      ready && !review.writable
        ? `${REVIEW_MODE_LABELS[mode]} · ${REVIEW_MODE_READ_ONLY_HINT}`
        : `${REVIEW_MODE_LABELS[mode]} · ${REVIEW_MODE_HINTS[mode]}`;
    return (
      <button
        key={mode}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={on}
        disabled={locked}
        data-review-mode-choice={mode}
        onClick={() => void choose(mode)}
        className="ph-icon-btn"
        style={
          on
            ? { borderColor: 'var(--line-strong)', color: 'var(--ink)', background: 'var(--surface-2)' }
            : undefined
        }
      >
        {mode === 'solo' ? (
          <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>
    );
  };

  return (
    <MoreSection
      id="review-policy"
      title="Review policy"
      side={
        <LoadSign
          state={
            review.load === 'error'
              ? 'error'
              : !ready || review.saving
                ? 'loading'
                : 'ready'
          }
        />
      }
    >
      <MoreRow
        icon={
          ready && review.reviewMode === 'solo' ? (
            <UserCheck className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Users className="h-4 w-4" aria-hidden="true" />
          )
        }
        label="Task review"
        title={ready ? REVIEW_MODE_HINTS[review.reviewMode] : undefined}
        value={
          ready ? (
            <span data-review-mode-value={review.reviewMode}>
              {REVIEW_MODE_LABELS[review.reviewMode]}
              {!review.writable && ' · Read-only'}
            </span>
          ) : undefined
        }
        dataAttrs={{
          'data-setting': 'review-mode',
          'data-review-mode-state': review.saving ? 'saving' : review.load,
        }}
        actions={<>{REVIEW_MODES.map((mode) => modeButton(mode))}</>}
      />
    </MoreSection>
  );
}

/** Look, where the workspace lives on this computer, and how to connect an agent. */
export function SettingsPage() {
  const {
    data,
    theme,
    setTheme,
    sampleProjectCount,
    samplesHidden,
    setSamplesHidden,
    connectionMode,
    demoSandbox,
    localAgents,
    refreshLocalAgents,
    connectLocalAgents,
    resetDemo,
    pushToast,
    previewLiveAlert,
    mentionGroups,
    mentionGroupsLoaded,
    saveMentionGroups,
    updateUiPreferences,
  } = useWorkspace();
  const workspaceAgents = agentsInWorkspace(data);
  const health = useServerHealth();
  const authSessionLoad = useAuthSession();
  const authSession = authSessionLoad.state === 'ready' ? authSessionLoad.value : null;
  const address = useMcpAddress();
  const desktopBadge = readDesktopBadge();
  const h = health.state === 'ready' ? health.value : null;
  const [connectingLocal, setConnectingLocal] = useState(false);
  const alertPrefs = useAlertPrefs();
  const pluginPrefs = usePluginPrefs();
  const [browserPermission, setBrowserPermission] = useState<'unsupported' | NotificationPermission>(
    () => browserNotificationSupport(),
  );

  useEffect(() => {
    const syncPermission = () => setBrowserPermission(browserNotificationSupport());
    window.addEventListener('focus', syncPermission);
    document.addEventListener('visibilitychange', syncPermission);

    let permStatus: PermissionStatus | null = null;
    let active = true;
    const queryPermissions = navigator.permissions?.query?.bind(navigator.permissions);
    if (queryPermissions) {
      void queryPermissions({ name: 'notifications' as PermissionName })
        .then((status) => {
          if (!active) return;
          permStatus = status;
          syncPermission();
          status.addEventListener('change', syncPermission);
        })
        .catch(() => undefined);
    }

    return () => {
      active = false;
      window.removeEventListener('focus', syncPermission);
      document.removeEventListener('visibilitychange', syncPermission);
      permStatus?.removeEventListener('change', syncPermission);
    };
  }, []);

  const handleToggleBrowserNotifications = async () => {
    if (demoSandbox) {
      pushToast('Browser notifications are turned off during the demo', 'info');
      return;
    }
    const livePermission = browserNotificationSupport();
    setBrowserPermission(livePermission);
    if (livePermission === 'denied' || livePermission === 'unsupported') return;
    if (alertPrefs.browserEnabled && livePermission === 'granted') {
      setBrowserNotificationsEnabled(false);
      return;
    }
    const perm = await requestBrowserNotificationPermission();
    setBrowserPermission(perm);
    if (perm === 'granted') {
      setBrowserNotificationsEnabled(true);
    }
  };

  useEffect(() => {
    refreshLocalAgents();
  }, [refreshLocalAgents]);

  const unconfiguredLocal = localAgents.detected.filter(
    (c) => !localAgents.configured.includes(c),
  );

  const handleConnectLocal = async () => {
    if (connectingLocal || unconfiguredLocal.length === 0) return;
    setConnectingLocal(true);
    try {
      await connectLocalAgents(unconfiguredLocal);
    } finally {
      setConnectingLocal(false);
    }
  };

  const themeButton = (mode: 'light' | 'dark') => {
    const label = mode === 'light' ? 'Light' : 'Dark';
    const on = theme === mode;
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={on}
        data-theme-choice={mode}
        onClick={() => {
          if (!on) setTheme(mode);
        }}
        className="ph-icon-btn"
        style={on ? { borderColor: 'var(--line-strong)', color: 'var(--ink)', background: 'var(--surface-2)' } : undefined}
      >
        {mode === 'light' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
      </button>
    );
  };

  const pathRow = (icon: ReactNode, label: string, path: string | undefined, key: string) =>
    path ? (
      <MoreRow
        icon={icon}
        label={label}
        value={<code className="text-small">{path}</code>}
        title={path}
        dataAttrs={{ 'data-setting': key }}
        actions={<CopyValueButton text={path} label={`Copy the ${label.toLowerCase()} path`} />}
      />
    ) : null;

  return (
    <MorePage title="Settings">
      <MoreSection title="Look">
        <MoreRow
          icon={theme === 'dark' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          label="Theme"
          value={theme === 'dark' ? 'Dark' : 'Light'}
          dataAttrs={{ 'data-setting': 'theme' }}
          actions={
            <>
              {themeButton('light')}
              {themeButton('dark')}
            </>
          }
        />
        {sampleProjectCount > 0 && (
          <MoreRow
            icon={samplesHidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            label="Example projects"
            value={
              <span className="tabular" title={`${sampleProjectCount} example projects`}>
                {samplesHidden ? 'Hidden (blank workspace)' : 'Shown'} · {sampleProjectCount}
              </span>
            }
            dataAttrs={{ 'data-setting': 'samples' }}
            actions={
              <button
                type="button"
                onClick={() => setSamplesHidden(!samplesHidden)}
                title={samplesHidden ? 'Show example projects' : 'Hide example projects'}
                aria-label={samplesHidden ? 'Show example projects' : 'Hide example projects'}
                aria-pressed={!samplesHidden}
                className="ph-icon-btn"
              >
                {samplesHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
            }
          />
        )}
      </MoreSection>

      <MoreSection title="Notifications">
        <MoreRow
          icon={alertPrefs.screenEnabled ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
          label="On-screen alerts"
          value={
            alertPrefs.screenEnabled
              ? 'On · Decisions, reports, milestones, and notes'
              : 'Muted'
          }
          dataAttrs={{ 'data-setting': 'screen-alerts' }}
          actions={
            <button
              type="button"
              onClick={() => {
                void updateUiPreferences({ screenAlertsEnabled: !alertPrefs.screenEnabled });
              }}
              title={alertPrefs.screenEnabled ? 'Mute on-screen alerts' : 'Turn on on-screen alerts'}
              aria-label={alertPrefs.screenEnabled ? 'Mute on-screen alerts' : 'Turn on on-screen alerts'}
              aria-pressed={alertPrefs.screenEnabled}
              className="ph-icon-btn"
              style={
                alertPrefs.screenEnabled
                  ? { borderColor: 'var(--line-strong)', color: 'var(--ink)', background: 'var(--surface-2)' }
                  : undefined
              }
            >
              {alertPrefs.screenEnabled ? (
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          }
        />
        <MoreRow
          icon={<LayoutGrid className="h-4 w-4" aria-hidden="true" />}
          label="Alert position"
          value={
            alertPrefs.screenEnabled
              ? ALERT_POSITION_LABELS[alertPrefs.position]
              : `${ALERT_POSITION_LABELS[alertPrefs.position]} · On-screen alerts muted`
          }
          dataAttrs={{ 'data-setting': 'alert-position' }}
          actions={
            <select
              aria-label="Notification position"
              data-alert-position-select=""
              value={alertPrefs.position}
              onChange={(e) => {
                const next = e.target.value as AlertPosition;
                void updateUiPreferences({ alertPosition: next });
                if (alertPrefs.screenEnabled) {
                  previewLiveAlert(ALERT_POSITION_LABELS[next]);
                }
              }}
              className="h-ctl-sm cursor-pointer rounded-ctl border px-2 text-small font-semibold transition hover:border-[var(--ink)]"
              style={{
                borderColor: 'var(--line-control)',
                background: 'var(--bg)',
                color: 'var(--ink)',
              }}
            >
              {ALERT_POSITIONS.map((pos) => (
                <option key={pos} value={pos}>
                  {ALERT_POSITION_LABELS[pos]}
                </option>
              ))}
            </select>
          }
        />
        {browserPermission !== 'unsupported' && (
          <MoreRow
            icon={
              alertPrefs.browserEnabled && browserPermission === 'granted' ? (
                <BellRing className="h-4 w-4" />
              ) : (
                <BellOff className="h-4 w-4" />
              )
            }
            label="Browser alerts"
            value={
              browserPermission === 'denied'
                ? 'Blocked in browser settings'
                : alertPrefs.browserEnabled && browserPermission === 'granted'
                  ? 'On · When this tab is in the background'
                  : 'Off'
            }
            dataAttrs={{ 'data-setting': 'browser-alerts' }}
            actions={
              <button
                type="button"
                disabled={browserPermission === 'denied'}
                onClick={() => void handleToggleBrowserNotifications()}
                title={
                  browserPermission === 'denied'
                    ? 'Notifications are blocked in your browser settings'
                    : alertPrefs.browserEnabled && browserPermission === 'granted'
                      ? 'Turn off browser alerts'
                      : 'Turn on browser alerts'
                }
                aria-label={
                  browserPermission === 'denied'
                    ? 'Notifications are blocked in your browser settings'
                    : alertPrefs.browserEnabled && browserPermission === 'granted'
                      ? 'Turn off browser alerts'
                      : 'Turn on browser alerts'
                }
                aria-pressed={alertPrefs.browserEnabled && browserPermission === 'granted'}
                className="ph-icon-btn"
                style={
                  alertPrefs.browserEnabled && browserPermission === 'granted'
                    ? { borderColor: 'var(--line-strong)', color: 'var(--ink)', background: 'var(--surface-2)' }
                    : undefined
                }
              >
                {alertPrefs.browserEnabled && browserPermission === 'granted' ? (
                  <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            }
          />
        )}
      </MoreSection>

      <MoreSection
        title="Plugins"
        side={
          <span className="text-small font-normal" style={{ color: 'var(--mute)' }}>
            Optional · 0 extra agent tools
          </span>
        }
      >
        {PHAROS_PLUGINS.map((plugin) => {
          const enabled = pluginPrefs[plugin.id];
          const Icon = plugin.id === 'calendar' ? CalendarDays : Bookmark;
          return (
            <MoreRow
              key={plugin.id}
              icon={<Icon className="h-4 w-4" aria-hidden="true" />}
              label={plugin.name}
              value={`${enabled ? 'On' : 'Off'} · ${plugin.description}`}
              title={plugin.description}
              dataAttrs={{ 'data-setting': `plugin-${plugin.id}` }}
              actions={
                <>
                  {enabled && (
                    <Link
                      to={plugin.route}
                      title={`Open ${plugin.name}`}
                      aria-label={`Open ${plugin.name}`}
                      className="ph-icon-btn"
                    >
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  )}
                  <button
                    type="button"
                    data-plugin-toggle={plugin.id}
                    aria-pressed={enabled}
                    aria-label={
                      enabled ? `Disable ${plugin.name} plugin` : `Enable ${plugin.name} plugin`
                    }
                    title={
                      enabled ? `Turn off ${plugin.name} plugin` : `Turn on ${plugin.name} plugin`
                    }
                    onClick={() => {
                      const nextEnabled = !enabled;
                      void updateUiPreferences(
                        { plugins: { [plugin.id]: nextEnabled } },
                        {
                          onLocalApplied: (localPersisted) => {
                            if (!localPersisted) {
                              pushToast(
                                'Saved for this session only (browser storage unavailable)',
                                'info',
                              );
                            }
                          },
                        },
                      );
                    }}
                    className="h-ctl-sm cursor-pointer rounded-ctl border px-2.5 text-small font-semibold transition hover:bg-[var(--surface-2)]"
                    style={
                      enabled
                        ? {
                            borderColor: 'var(--line-strong)',
                            color: 'var(--ink)',
                            background: 'var(--surface-2)',
                          }
                        : {
                            borderColor: 'var(--line)',
                            color: 'var(--mute)',
                            background: 'transparent',
                          }
                    }
                  >
                    {enabled ? 'On' : 'Off'}
                  </button>
                </>
              }
            />
          );
        })}
      </MoreSection>

      <MoreSection
        title="Workspace on this computer"
        side={<LoadSign state={health.state} />}
      >
        {connectionMode !== 'server' ? (
          <MoreRow
            icon={<ConnectionDot state="sample" />}
            label="Sample data"
            value={CONNECTION_WORD.sample}
            dataAttrs={{ 'data-setting': 'sample-data' }}
            actions={
              <button
                type="button"
                onClick={resetDemo}
                title="Reset sample data"
                aria-label="Reset sample data"
                className="ph-icon-btn"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            }
          />
        ) : h ? (
          <>
            {(h.version || h.commitSha || h.envLabel) && (
              <MoreRow
                icon={<Tag className="h-4 w-4" />}
                label="Version"
                dataAttrs={{ 'data-setting': 'version' }}
                value={
                  <code className="tabular text-small">
                    {[
                      h.version ? `v${h.version}` : undefined,
                      h.commitSha,
                      h.envLabel ?? 'Live',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </code>
                }
                actions={
                  h.commitSha ? (
                    <CopyValueButton text={h.commitSha} label="Copy the running commit SHA" />
                  ) : undefined
                }
              />
            )}
            {desktopBadge && (
              <MoreRow
                icon={<Monitor className="h-4 w-4" aria-hidden="true" />}
                label="Desktop app"
                dataAttrs={{ 'data-setting': 'desktop-app' }}
                value={
                  <span className="tabular text-small">
                    {[
                      desktopBadge.versions?.electron
                        ? `Electron ${desktopBadge.versions.electron}`
                        : 'Desktop runtime',
                      'Opt-in updates & 1-click Agent Setup in app menu',
                    ].join(' · ')}
                  </span>
                }
              />
            )}
            {pathRow(<FolderOpen className="h-4 w-4" />, 'Folder', h.homeDir, 'home')}
            {pathRow(<Database className="h-4 w-4" />, 'Database', h.dbPath, 'db')}
            {pathRow(<HardDrive className="h-4 w-4" />, 'Files', h.filesDir, 'files')}
            {h.backupCount !== undefined && (
              <MoreRow
                icon={<Archive className="h-4 w-4" />}
                label="Saved copies"
                title={h.backupsDir}
                dataAttrs={{ 'data-setting': 'backups' }}
                value={
                  <span className="tabular">
                    <span data-count="backups">{h.backupCount}</span>
                    {h.latestBackupAt && (
                      <span title={`Latest copy ${formatClaimTime(h.latestBackupAt)}`}>
                        {' '}
                        · {formatClaimTime(h.latestBackupAt)}
                      </span>
                    )}
                  </span>
                }
                actions={
                  <>
                    {/* One consistent copy of the whole database, saved by the browser */}
                    <a
                      href="/api/backup"
                      download
                      data-backup-download=""
                      title="Download a backup of the workspace"
                      aria-label="Download a backup of the workspace"
                      className="ph-icon-btn"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                    {h.backupsDir && (
                      <CopyValueButton text={h.backupsDir} label="Copy the saved copies path" />
                    )}
                  </>
                }
              />
            )}
          </>
        ) : (
          <div className="min-h-11" />
        )}
      </MoreSection>

      {connectionMode === 'server' && !demoSandbox && <ReviewPolicySection pushToast={pushToast} />}

      <MentionGroupsSection
        groups={mentionGroups}
        loaded={mentionGroupsLoaded}
        onSave={saveMentionGroups}
        workspaceAgents={workspaceAgents}
      />

      {authSession?.browserSignIn && (
        <SecuritySignInSection authSession={authSession} pushToast={pushToast} />
      )}

      <MoreSection
        id="connect"
        title="Connect an agent"
        side={
          <div className="flex items-center gap-3">
            <Link
              to="/onboarding"
              className="ph-press inline-flex items-center gap-1 text-small font-semibold no-underline hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Open onboarding
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
            {h?.toolCount !== undefined && (
              <span
                className="tabular inline-flex items-center gap-1 text-small font-normal"
                style={{ color: 'var(--mute)' }}
                title={`${h.toolCount} agent tools`}
                data-count="tools"
              >
                <Plug className="h-3 w-3" aria-hidden="true" />
                {h.toolCount}
              </span>
            )}
          </div>
        }
      >
        <div className="space-y-3 py-3">
          {localAgents.available && localAgents.detected.length > 0 && (
            <div
              data-settings-local-connect=""
              className="ph-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
                  1-click local setup
                </div>
                <div className="text-small" style={{ color: 'var(--mute)' }}>
                  {unconfiguredLocal.length > 0
                    ? `Ready to connect: ${unconfiguredLocal.map(formatLocalAgentName).join(', ')}${
                        localAgents.configured.length > 0
                          ? ` · already configured: ${localAgents.configured.map(formatLocalAgentName).join(', ')}`
                          : ''
                      }`
                    : `All detected local agents are already configured (${localAgents.configured.map(formatLocalAgentName).join(', ')}).`}
                </div>
              </div>
              {unconfiguredLocal.length > 0 && (
                <button
                  type="button"
                  data-connect-local-btn=""
                  disabled={connectingLocal}
                  onClick={() => void handleConnectLocal()}
                  className="ph-press inline-flex h-ctl shrink-0 cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold hover:opacity-90 disabled:opacity-60"
                  style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                >
                  <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                  {connectingLocal ? 'Connecting…' : 'Connect detected agents'}
                </button>
              )}
            </div>
          )}
          <ConnectAgent address={address} />
        </div>
      </MoreSection>
    </MorePage>
  );
}
