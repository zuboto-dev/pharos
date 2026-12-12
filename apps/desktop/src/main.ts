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
} from 'electron';
import { ensurePharosDirs, resolvePharosPaths } from '@pharos/server/paths';
import {
  assertSupportedDesktopRuntime,
  buildBrowserWindowOptions,
  buildDesktopMenuSpec,
  checkDesktopHealth,
  clampWindowStateToDisplays,
  createBeforeQuitHandler,
  createDesktopBackup,
  isSafeExternalUrl,
  loadWindowState,
  resolveDesktopPreloadPath,
  resolveDesktopStaticDir,
  resolveOrStartDesktopServer,
  saveWindowState,
  wireWebContentsSecurityGuards,
  type DesktopMenuActionId,
  type DesktopMenuItemSpec,
  type DesktopSession,
} from './runtime.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let activeSession: DesktopSession | null = null;
let isQuitting = false;
let shutdownPromise: Promise<void> | null = null;

function getWindowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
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

async function runMenuAction(action: DesktopMenuActionId): Promise<void> {
  const session = activeSession;
  if (!session) return;

  switch (action) {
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
  });

  const mapItem = (item: DesktopMenuItemSpec): MenuItemConstructorOptions => {
    if (item.type === 'separator') {
      return { type: 'separator' };
    }
    const base: MenuItemConstructorOptions = {
      ...(item.id !== undefined ? { id: item.id } : {}),
      ...(item.label !== undefined ? { label: item.label } : {}),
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
    createBeforeQuitHandler(shutdownCleanly, () => {
      app.exit(0);
    }),
  );

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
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
    const staticDir = resolveDesktopStaticDir({ moduleDir: __dirname });
    const session = await resolveOrStartDesktopServer({ staticDir });
    activeSession = session;
    Menu.setApplicationMenu(buildNativeMenu(session));
    createMainWindow(session);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[pharos-desktop] startup error: ${message}`);
    dialog.showErrorBox('Pharos Failed to Start', message);
    app.exit(1);
  }
}

void bootstrapDesktopApp();
