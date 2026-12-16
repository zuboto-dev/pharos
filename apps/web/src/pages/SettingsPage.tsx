import { useEffect, useState, type ReactNode } from 'react';
import {
  Archive,
  ArrowRight,
  Bell,
  BellOff,
  BellRing,
  Bookmark,
  CalendarDays,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  Monitor,
  Moon,
  Plug,
  RotateCcw,
  Sun,
  Tag,
} from 'lucide-react';
import { Link } from 'react-router';
import { ConnectAgent, useMcpAddress } from '../components/FirstRunPanel';
import { CONNECTION_WORD, ConnectionDot } from '../components/Marks';
import { CopyValueButton, LoadSign, MorePage, MoreRow, MoreSection } from '../components/MorePage';
import {
  ALERT_POSITIONS,
  ALERT_POSITION_LABELS,
  browserNotificationSupport,
  requestBrowserNotificationPermission,
  setAlertPosition,
  setBrowserNotificationsEnabled,
  setScreenAlertsEnabled,
  useAlertPrefs,
  type AlertPosition,
} from '../lib/liveAlerts';
import { PHAROS_PLUGINS, setPluginEnabled, usePluginPrefs } from '../lib/plugins';
import { formatClaimTime } from '../lib/theme';
import { useServerHealth } from '../lib/serverInfo';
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

/** Look, where the workspace lives on this computer, and how to connect an agent. */
export function SettingsPage() {
  const {
    theme,
    toggleTheme,
    sampleProjectCount,
    samplesHidden,
    setSamplesHidden,
    connectionMode,
    localAgents,
    refreshLocalAgents,
    connectLocalAgents,
    resetDemo,
    pushToast,
    previewLiveAlert,
  } = useWorkspace();
  const health = useServerHealth();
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
          if (!on) toggleTheme();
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
              onClick={() => setScreenAlertsEnabled(!alertPrefs.screenEnabled)}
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
                setAlertPosition(next);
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
                      const res = setPluginEnabled(plugin.id, !enabled);
                      if (!res.persisted) {
                        pushToast('Saved for this session only (browser storage unavailable)', 'info');
                      }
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
