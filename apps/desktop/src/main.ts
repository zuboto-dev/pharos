import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  screen,
  shell,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from 'electron';
import { ensurePharosDirs, resolvePharosPaths } from '@pharos/server/paths';
import {
  assertSupportedDesktopRuntime,
  buildBrowserWindowOptions,
  buildDesktopMenuSpec,
  checkDesktopHealth,
  clampWindowStateToDisplays,
  connectDesktopLocalAgents,
  createBeforeQuitHandler,
  createDesktopBackup,
  formatDesktopAgentName,
  inspectDesktopLocalAgents,
  isAllowedAppNavigation,
  isSafeExternalUrl,
  loadWindowState,
  readDesktopPackageVersion,
  resolveDesktopPreloadPath,
  resolveDesktopStaticDir,
  resolveOrStartDesktopServer,
  saveWindowState,
  wireWebContentsSecurityGuards,
  type DesktopMenuActionId,
  type DesktopMenuItemSpec,
  type DesktopSession,
} from './runtime.js';
import {
  createDesktopUpdateCoordinator,
  DEFAULT_DESKTOP_PREFERENCES,
  isApprovedReleaseUrl,
  isUpdateCheckDisabled,
  loadDesktopPreferences,
  saveDesktopPreferences,
  type DesktopPreferences,
} from './updates.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let activeSession: DesktopSession | null = null;
let desktopPrefs: DesktopPreferences = { ...DEFAULT_DESKTOP_PREFERENCES };
let updateCoordinator: ReturnType<typeof createDesktopUpdateCoordinator> | null = null;
let isQuitting = false;
let isInstallingUpdate = false;
let updateUiFlowInFlight: Promise<void> | null = null;
let shutdownPromise: Promise<void> | null = null;

function getWindowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function getPreferencesPath(): string {
  return join(app.getPath('userData'), 'desktop-preferences.json');
}

function showDialog(opts: MessageBoxOptions) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return dialog.showMessageBox(mainWindow, opts);
  }
  return dialog.showMessageBox(opts);
}

function navigateMainWindow(session: DesktopSession, pathAndHash: string): void {
  const targetUrl = `${session.url}${pathAndHash}`;
  if (!isAllowedAppNavigation(targetUrl, session.origin)) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(session);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow();
    void mainWindow.loadURL(targetUrl).catch((err) => {
      console.warn('[pharos-desktop] failed to navigate main window:', err);
    });
  }
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function openExternalSafely(url: string): void {
  if (!isSafeExternalUrl(url)) return;
  void shell.openExternal(url).catch((err) => {
    console.warn('[pharos-desktop] failed to open external URL:', err);
  });
}

async function runUpdateCheck(options: { silent: boolean }): Promise<void> {
  const coordinator = updateCoordinator;
  if (!coordinator) return;
  if (updateUiFlowInFlight) {
    // Coalesce overlapping startup + manual checks; never stack duplicate dialogs.
    return updateUiFlowInFlight;
  }

  updateUiFlowInFlight = (async () => {
    const result = await coordinator.check();

    if (result.status === 'disabled') {
      if (!options.silent) {
        await showDialog({
          type: 'info',
          title: 'Pharos Updates Disabled',
          message: 'Update checks are disabled in this environment.',
          detail: result.message,
          buttons: ['OK'],
        });
      }
      return;
    }

    if (result.status === 'up-to-date') {
      if (!options.silent) {
        await showDialog({
          type: 'info',
          title: 'Pharos is Up to Date',
          message: `You are running the latest version (v${result.currentVersion}).`,
          detail:
            'Automatic startup checks remain opt-in (off by default) and can be toggled anytime from the app menu.',
          buttons: ['OK'],
        });
      }
      return;
    }

    if (result.status === 'error') {
      if (!options.silent) {
        const response = await showDialog({
          type: 'warning',
          title: 'Could Not Check for Updates',
          message: 'Pharos could not verify the latest release.',
          detail: result.message,
          buttons: ['OK', 'Open GitHub Releases'],
          defaultId: 0,
          cancelId: 0,
        });
        if (response.response === 1 && isApprovedReleaseUrl(result.releasesUrl)) {
          openExternalSafely(result.releasesUrl);
        }
      }
      return;
    }

    const details = [
      `Current version: v${result.currentVersion}`,
      `Available version: v${result.latestVersion}`,
      ...(result.publishedAt ? [`Published: ${result.publishedAt.slice(0, 10)}`] : []),
      ...(result.notesSummary ? ['', result.notesSummary] : []),
    ].join('\n');

    if (result.canInstallInApp) {
      const response = await showDialog({
        type: 'info',
        title: 'Pharos Update Available',
        message: `${result.releaseName} is available.`,
        detail: details,
        buttons: ['Download & Install', 'Open Release Page', 'Later'],
        defaultId: 0,
        cancelId: 2,
      });
      if (response.response === 1) {
        if (isApprovedReleaseUrl(result.releaseUrl)) {
          openExternalSafely(result.releaseUrl);
        }
        return;
      }
      if (response.response !== 0) {
        return;
      }

      const download = await coordinator.download(result.latestVersion, result.releaseUrl);
      if (!download.ok) {
        const errResponse = await showDialog({
          type: 'warning',
          title: 'Manual Download Needed',
          message: 'Could not install update automatically.',
          detail: download.message,
          buttons: ['Open Release Page', 'OK'],
          defaultId: 0,
          cancelId: 1,
        });
        if (errResponse.response === 0 && isApprovedReleaseUrl(download.fallbackReleaseUrl)) {
          openExternalSafely(download.fallbackReleaseUrl);
        }
        return;
      }

      const restartResponse = await showDialog({
        type: 'info',
        title: 'Update Ready to Install',
        message: `Pharos v${download.version} has been downloaded.`,
        detail: 'Pharos will close its local server cleanly and restart to apply the update.',
        buttons: ['Restart & Install', 'Later'],
        defaultId: 0,
        cancelId: 1,
      });
      if (restartResponse.response === 0) {
        // Keep the window and embedded server alive until electron-updater actually initiates
        // app.quit() -> before-quit, so async updater errors recover cleanly without a dead app.
        isInstallingUpdate = true;
        const recoverFromInstallError = (message: string, fallbackUrl: string) => {
          isInstallingUpdate = false;
          if (!mainWindow || mainWindow.isDestroyed()) {
            if (activeSession) createMainWindow(activeSession);
          } else {
            focusMainWindow();
          }
          void showDialog({
            type: 'warning',
            title: 'Manual Download Needed',
            message: 'Could not restart to install the update.',
            detail: message,
            buttons: ['Open Release Page', 'OK'],
            defaultId: 0,
            cancelId: 1,
          }).then((res) => {
            if (res.response === 0 && isApprovedReleaseUrl(fallbackUrl)) {
              openExternalSafely(fallbackUrl);
            }
          });
        };

        const launch = download.install((errMessage, fallbackUrl) => {
          recoverFromInstallError(errMessage, fallbackUrl);
        });
        if (!launch.started) {
          recoverFromInstallError(
            launch.errorMessage ?? 'Update installer could not start.',
            download.fallbackReleaseUrl,
          );
        }
      }
      return;
    }

    const response = await showDialog({
      type: 'info',
      title: 'Pharos Update Available',
      message: `${result.releaseName} is available on GitHub Releases.`,
      detail: details,
      buttons: ['Open Release Page', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response.response === 0 && isApprovedReleaseUrl(result.releaseUrl)) {
      openExternalSafely(result.releaseUrl);
    }
  })().finally(() => {
    updateUiFlowInFlight = null;
  });

  return updateUiFlowInFlight;
}

async function runAgentSetupAction(session: DesktopSession): Promise<void> {
  try {
    const status = await inspectDesktopLocalAgents(session);
    if (!status.available) {
      const response = await showDialog({
        type: 'info',
        title: 'Local Agent Setup Unavailable',
        message: '1-click local agent setup is disabled on this server instance.',
        detail: `You can still connect manually using the MCP endpoint:\n${session.mcpUrl}`,
        buttons: ['Open Setup in App', 'Copy MCP Endpoint', 'OK'],
        defaultId: 0,
        cancelId: 2,
      });
      if (response.response === 0) {
        navigateMainWindow(session, '/settings#connect');
      } else if (response.response === 1) {
        clipboard.writeText(session.mcpUrl);
      }
      return;
    }

    if (status.unconfigured.length > 0) {
      const readyNames = status.unconfigured.map(formatDesktopAgentName).join(', ');
      const configuredNames = status.configured.map(formatDesktopAgentName).join(', ');
      const detailLines = [
        `Ready to connect: ${readyNames}`,
        ...(configuredNames ? [`Already configured: ${configuredNames}`] : []),
        `MCP Endpoint: ${session.mcpUrl}`,
        '',
        'Pharos will configure MCP access, reporting rules, and the bundled visual brief skill without touching your other settings.',
      ];
      const response = await showDialog({
        type: 'question',
        title: 'Set Up Local AI Agents',
        message: `Connect ${status.unconfigured.length} detected AI client${status.unconfigured.length === 1 ? '' : 's'} to Pharos?`,
        detail: detailLines.join('\n'),
        buttons: ['Connect Detected Agents', 'Open Setup in App', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      if (response.response === 1) {
        navigateMainWindow(session, '/settings#connect');
        return;
      }
      if (response.response !== 0) {
        return;
      }

      const result = await connectDesktopLocalAgents(session, status.unconfigured);
      const connectedNames = result.connected.map(formatDesktopAgentName).join(', ');
      const doneResponse = await showDialog({
        type: 'info',
        title: 'Local AI Agents Connected',
        message:
          result.connected.length > 0
            ? `Connected: ${connectedNames}`
            : 'All detected local AI agents are already configured.',
        detail: [
          `MCP Endpoint: ${session.mcpUrl}`,
          'Restart any open agent sessions so the new Pharos rules and visual brief skill load.',
        ].join('\n'),
        buttons: ['OK', 'Open Setup in App'],
        defaultId: 0,
        cancelId: 0,
      });
      if (doneResponse.response === 1) {
        navigateMainWindow(session, '/settings#connect');
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.reload();
      }
      return;
    }

    if (status.configured.length > 0) {
      const configuredNames = status.configured.map(formatDesktopAgentName).join(', ');
      const hookWarnings = Object.entries(status.hooks)
        .filter(([, h]) => h.status !== 'installed')
        .map(([client, h]) => `- ${formatDesktopAgentName(client)} hook (${h.status}): ${h.detail}`);
      const response = await showDialog({
        type: hookWarnings.length > 0 ? 'warning' : 'info',
        title: 'Local AI Agents Ready',
        message:
          hookWarnings.length > 0
            ? 'Detected local AI agents are registered, with hook warnings.'
            : 'All detected local AI agents are already registered.',
        detail: [
          `Registered clients: ${configuredNames}`,
          `Active MCP Endpoint: ${session.mcpUrl}`,
          ...(hookWarnings.length > 0 ? ['', 'Hook health notes:', ...hookWarnings] : []),
          '',
          'Existing MCP configs are preserved untouched. Use Settings if you want to inspect the active endpoint or install the Claude Desktop .mcpb extension.',
        ].join('\n'),
        buttons: ['OK', 'Open Setup in App', 'Copy MCP Endpoint'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response.response === 1) {
        navigateMainWindow(session, '/settings#connect');
      } else if (response.response === 2) {
        clipboard.writeText(session.mcpUrl);
      }
      return;
    }

    const response = await showDialog({
      type: 'info',
      title: 'Set Up Local AI Agents',
      message: 'No local AI coding clients were auto-detected yet.',
      detail: [
        'Pharos auto-detects Antigravity, Claude Code, Codex, and Cursor once installed.',
        `For Claude Desktop or custom MCP clients, connect to:\n${session.mcpUrl}`,
      ].join('\n'),
      buttons: ['Open Setup in App', 'Copy MCP Endpoint', 'OK'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response.response === 0) {
      navigateMainWindow(session, '/settings#connect');
    } else if (response.response === 1) {
      clipboard.writeText(session.mcpUrl);
    }
  } catch (err) {
    dialog.showErrorBox(
      'Local Agent Setup Failed',
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function runMenuAction(action: DesktopMenuActionId): Promise<void> {
  const session = activeSession;
  if (!session) return;

  switch (action) {
    case 'setup-agents': {
      await runAgentSetupAction(session);
      return;
    }

    case 'check-updates': {
      await runUpdateCheck({ silent: false });
      return;
    }

    case 'toggle-auto-updates': {
      const nextPrefs: DesktopPreferences = {
        ...desktopPrefs,
        checkUpdatesOnStartup: !desktopPrefs.checkUpdatesOnStartup,
      };
      const saved = saveDesktopPreferences(getPreferencesPath(), nextPrefs);
      if (saved) {
        desktopPrefs = nextPrefs;
      } else {
        // Restore actual persisted state so a failed opt-out never misleads the user.
        desktopPrefs = loadDesktopPreferences(getPreferencesPath());
        dialog.showErrorBox(
          'Could Not Save Update Preference',
          `Pharos could not write ${getPreferencesPath()}. The previous setting (${desktopPrefs.checkUpdatesOnStartup ? 'enabled' : 'disabled'}) remains active.`,
        );
      }
      Menu.setApplicationMenu(buildNativeMenu(session));
      return;
    }

    case 'copy-mcp-url': {
      clipboard.writeText(session.mcpUrl);
      const opts = {
        type: 'info' as const,
        title: 'Pharos MCP Endpoint Copied',
        message: 'Copied local Pharos MCP URL to clipboard.',
        detail: `${session.mcpUrl}\n\nUse this Streamable HTTP endpoint in CLI and IDE MCP clients.`,
        buttons: ['OK'],
      };
      if (mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, opts);
      } else {
        await dialog.showMessageBox(opts);
      }
      return;
    }

    case 'create-backup': {
      try {
        const result = await createDesktopBackup(session);
        const opts = {
          type: 'info' as const,
          title: 'Pharos Backup Saved',
          message: 'Created a consistent SQLite snapshot.',
          detail: `File: ${result.backupFile}\nTotal backups kept: ${result.totalBackups}`,
          buttons: ['OK', 'Open Backups Folder'],
          defaultId: 0,
          cancelId: 0,
        };
        const response =
          mainWindow && !mainWindow.isDestroyed()
            ? await dialog.showMessageBox(mainWindow, opts)
            : await dialog.showMessageBox(opts);
        if (response.response === 1) {
          const openErr = await shell.openPath(result.backupsDir);
          if (openErr) {
            dialog.showErrorBox('Could Not Open Backups Folder', openErr);
          }
        }
      } catch (err) {
        dialog.showErrorBox(
          'Pharos Backup Failed',
          err instanceof Error ? err.message : String(err),
        );
      }
      return;
    }

    case 'open-data-folder': {
      const paths = resolvePharosPaths(session.homeDir);
      ensurePharosDirs(paths);
      const openErr = await shell.openPath(paths.homeDir);
      if (openErr) {
        dialog.showErrorBox('Could Not Open Pharos Data Folder', openErr);
      }
      return;
    }

    case 'open-in-browser': {
      openExternalSafely(session.url);
      return;
    }

    case 'check-health': {
      const report = await checkDesktopHealth(session);
      const lines = [
        `Status: ${report.healthy ? 'Healthy' : 'Unreachable'}`,
        `Mode: ${report.mode === 'attached' ? 'Attached to existing local server' : 'Embedded local server'}`,
        `URL: ${report.url}`,
        `MCP Endpoint: ${report.mcpUrl}`,
        `MCP Tools: ${report.toolCount !== null ? String(report.toolCount) : 'unknown'}`,
        `Version: ${report.version}`,
        `Workspace: ${report.homeDir}`,
        ...(report.backupCount !== undefined ? [`Backups: ${report.backupCount}`] : []),
        ...(report.sseClients !== undefined ? [`Live SSE Clients: ${report.sseClients}`] : []),
        ...(!report.healthy ? [`Detail: ${report.detail}`] : []),
      ];
      const opts = {
        type: (report.healthy ? 'info' : 'warning') as 'info' | 'warning',
        title: 'Pharos Server Health',
        message: report.healthy ? 'Local Pharos server is healthy.' : 'Local Pharos server check failed.',
        detail: lines.join('\n'),
        buttons: ['OK'],
      };
      if (mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, opts);
      } else {
        await dialog.showMessageBox(opts);
      }
      return;
    }

    case 'reload': {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.reload();
      }
      return;
    }
  }
}

function buildNativeMenu(session: DesktopSession): Menu {
  const spec = buildDesktopMenuSpec({
    platform: process.platform,
    mcpUrl: session.mcpUrl,
    appUrl: session.url,
    homeDir: session.homeDir,
    checkUpdatesOnStartup: desktopPrefs.checkUpdatesOnStartup,
  });

  const mapItem = (item: DesktopMenuItemSpec): MenuItemConstructorOptions => {
    if (item.type === 'separator') {
      return { type: 'separator' };
    }
    const base: MenuItemConstructorOptions = {
      ...(item.id !== undefined ? { id: item.id } : {}),
      ...(item.label !== undefined ? { label: item.label } : {}),
      ...(item.type !== undefined ? { type: item.type } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.role !== undefined ? { role: item.role } : {}),
      ...(item.accelerator !== undefined ? { accelerator: item.accelerator } : {}),
    };
    if (item.action) {
      const actionId = item.action;
      base.click = () => {
        void runMenuAction(actionId);
      };
    }
    return base;
  };

  const template: MenuItemConstructorOptions[] = spec.map((section) => ({
    id: section.id,
    label: section.label,
    submenu: section.items.map(mapItem),
  }));

  return Menu.buildFromTemplate(template);
}

function createMainWindow(session: DesktopSession): BrowserWindow {
  const statePath = getWindowStatePath();
  const displayWorkAreas = screen.getAllDisplays().map((d) => d.workArea);
  const savedState = clampWindowStateToDisplays(loadWindowState(statePath), displayWorkAreas);
  const preloadPath = resolveDesktopPreloadPath(__dirname);
  const win = new BrowserWindow(buildBrowserWindowOptions(preloadPath, savedState));

  let currentState = { ...savedState };
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  const persistBounds = () => {
    if (win.isDestroyed()) return;
    const isMaximized = win.isMaximized();
    if (!isMaximized) {
      const bounds = win.getBounds();
      currentState = {
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        isMaximized: false,
      };
    } else {
      currentState = { ...currentState, isMaximized: true };
    }
    saveWindowState(statePath, currentState);
  };
  const schedulePersist = () => {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistBounds();
    }, 250);
  };

  win.on('resize', schedulePersist);
  win.on('move', schedulePersist);
  win.on('maximize', schedulePersist);
  win.on('unmaximize', schedulePersist);
  win.on('close', () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    persistBounds();
  });
  win.on('closed', () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  let shown = false;
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    shown = true;
    if (savedState.isMaximized) {
      win.maximize();
    }
    win.show();
  });

  win.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isQuitting || !isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED
      console.warn(
        `[pharos-desktop] main frame failed to load ${validatedURL} (${errorCode}): ${errorDescription}`,
      );
      if (!shown && !win.isDestroyed()) {
        shown = true;
        win.show();
      }
      void dialog
        .showMessageBox(win, {
          type: 'error',
          title: 'Pharos Could Not Load Workspace',
          message: 'Unable to load the local Pharos interface.',
          detail: `${validatedURL}\n${errorDescription} (code ${errorCode})`,
          buttons: ['Retry', 'Quit'],
          defaultId: 0,
          cancelId: 1,
        })
        .then((res) => {
          if (res.response === 0 && !win.isDestroyed()) {
            void win.loadURL(session.url).catch((err) => {
              console.warn('[pharos-desktop] retry loadURL failed:', err);
            });
          } else {
            app.quit();
          }
        });
    },
  );

  void win.loadURL(session.url).catch((err) => {
    console.warn('[pharos-desktop] initial loadURL failed:', err);
  });
  mainWindow = win;
  return win;
}

function shutdownCleanly(): Promise<void> {
  isQuitting = true;
  if (!shutdownPromise) {
    shutdownPromise = (async () => {
      // Persist bounds and tear down open BrowserWindows cleanly before closing local server
      // so renderer connections drop immediately and macOS quit never stalls on window teardown.
      const statePath = getWindowStatePath();
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        try {
          if (!win.isMaximized()) {
            const bounds = win.getBounds();
            saveWindowState(statePath, {
              width: bounds.width,
              height: bounds.height,
              x: bounds.x,
              y: bounds.y,
              isMaximized: false,
            });
          } else {
            const existing = loadWindowState(statePath);
            saveWindowState(statePath, { ...existing, isMaximized: true });
          }
        } catch {
          // Non-fatal window bounds persistence failure during exit
        }
        win.destroy();
      }
      mainWindow = null;

      const session = activeSession;
      activeSession = null;
      if (session) {
        try {
          await session.close();
        } catch (err) {
          console.error('[pharos-desktop] error during server shutdown:', err);
        }
      }
    })();
  }
  return shutdownPromise;
}

async function bootstrapDesktopApp(): Promise<void> {
  try {
    assertSupportedDesktopRuntime();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[pharos-desktop] ${message}`);
    dialog.showErrorBox('Unsupported Runtime Version', message);
    app.exit(1);
    return;
  }

  const hasSingleInstanceLock = app.requestSingleInstanceLock();
  if (!hasSingleInstanceLock) {
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    focusMainWindow();
  });

  app.on('web-contents-created', (_event, contents) => {
    wireWebContentsSecurityGuards(contents, {
      getAppOrigin: () => activeSession?.origin ?? '',
      openExternal: openExternalSafely,
    });
  });

  app.on(
    'before-quit',
    createBeforeQuitHandler(
      shutdownCleanly,
      () => {
        app.exit(0);
      },
      () => {
        // Let Electron finish app.quit() -> will-quit cleanly so Squirrel.Mac / NSIS installs the update.
        app.quit();
      },
      () => isInstallingUpdate,
    ),
  );

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !isInstallingUpdate) {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && activeSession) {
      createMainWindow(activeSession);
    } else {
      focusMainWindow();
    }
  });

  const handleTerminationSignal = () => {
    void shutdownCleanly().finally(() => {
      app.exit(0);
    });
  };
  process.on('SIGINT', handleTerminationSignal);
  process.on('SIGTERM', handleTerminationSignal);

  await app.whenReady();

  try {
    desktopPrefs = loadDesktopPreferences(getPreferencesPath());
    const appVersion =
      app.isPackaged && app.getVersion().trim() ? app.getVersion().trim() : readDesktopPackageVersion();
    updateCoordinator = createDesktopUpdateCoordinator({
      currentVersion: appVersion,
      isPackaged: app.isPackaged,
    });

    const staticDir = resolveDesktopStaticDir({ moduleDir: __dirname });
    const session = await resolveOrStartDesktopServer({ staticDir });
    activeSession = session;
    Menu.setApplicationMenu(buildNativeMenu(session));
    createMainWindow(session);

    // Strictly opt-in: never contact GitHub on startup unless the owner enabled automatic checks.
    if (desktopPrefs.checkUpdatesOnStartup && !isUpdateCheckDisabled()) {
      void runUpdateCheck({ silent: true }).catch((err) => {
        console.warn('[pharos-desktop] background update check failed:', err);
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[pharos-desktop] startup error: ${message}`);
    dialog.showErrorBox('Pharos Failed to Start', message);
    app.exit(1);
  }
}

void bootstrapDesktopApp();
