import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, get as httpGet, type RequestListener, type Server } from 'node:http';
import { createConnection } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { startPharosServer, type StartedPharosServer } from '@pharos/server/local';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertSupportedDesktopRuntime,
  buildBrowserWindowOptions,
  buildDesktopMenuSpec,
  checkDesktopHealth,
  clampWindowStateToDisplays,
  connectDesktopLocalAgents,
  createBeforeQuitHandler,
  createDesktopBackup,
  createDesktopBridgeInfo,
  decideWindowOpenAction,
  DEFAULT_WINDOW_BOUNDS,
  extractNavigationUrl,
  formatDesktopAgentName,
  inspectDesktopLocalAgents,
  isAllowedAppNavigation,
  isAllowedPermissionRequest,
  isSafeExternalUrl,
  isSupportedElectronVersion,
  isSupportedNodeVersion,
  loadWindowState,
  normalizeDesktopHost,
  parsePreferredPort,
  parseSemverTuple,
  probeLocalPharosHealth,
  resolveDesktopPreloadPath,
  resolveDesktopStaticDir,
  resolveOrStartDesktopServer,
  sanitizeWindowState,
  saveWindowState,
  wireWebContentsSecurityGuards,
  type DesktopSession,
  type GuardableEvent,
  type GuardableWebContents,
} from './runtime.js';
import {
  buildCanonicalReleaseUrl,
  checkForDesktopUpdates,
  compareSemver,
  createDesktopUpdateCoordinator,
  DEFAULT_DESKTOP_PREFERENCES,
  GITHUB_RELEASES_PAGE_URL,
  isApprovedReleaseUrl,
  isPrereleaseVersion,
  isUpdateCheckDisabled,
  loadDesktopPreferences,
  sanitizeDesktopPreferences,
  saveDesktopPreferences,
  type ElectronAutoUpdaterLike,
} from './updates.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, '..');
const repoRoot = resolve(desktopDir, '../..');
const stageScriptPath = join(desktopDir, 'scripts', 'stage-desktop.mjs');

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

const silentLogger = {
  log: () => {},
  warn: () => {},
};

function makeTempDir(prefix = 'pharos-desktop-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStaticFixtureDir(): string {
  const dir = makeTempDir('pharos-desktop-web-');
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><html><head><title>Pharos Test</title></head><body><div id="root">Pharos Desktop Fixture</div></body></html>\n',
    'utf8',
  );
  return dir;
}

function assertNoSymlinks(dir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = lstatSync(full);
    expect(stat.isSymbolicLink(), `unexpected symlink at ${full}`).toBe(false);
    if (stat.isDirectory()) {
      assertNoSymlinks(full);
    }
  }
}

function listenRawHttpServer(
  handler: RequestListener,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer(handler);
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        rejectPromise(new Error('Expected TCP address'));
        return;
      }
      resolvePromise({ server, port: addr.port });
    });
  });
}

function closeRawHttpServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

function hasWorkspaceBuildOutputs(): boolean {
  const required = [
    join(repoRoot, 'packages', 'schema', 'dist', 'index.js'),
    join(repoRoot, 'apps', 'server', 'dist', 'index.js'),
    join(repoRoot, 'apps', 'web', 'dist', 'index.html'),
    join(desktopDir, 'dist', 'main.js'),
    join(desktopDir, 'dist', 'runtime.js'),
    join(desktopDir, 'dist', 'updates.js'),
    join(desktopDir, 'dist', 'preload.cjs'),
  ];
  return required.every((f) => existsSync(f));
}

function loadOrCompilePreloadSource(): string {
  const compiledPath = resolveDesktopPreloadPath(join(desktopDir, 'dist'));
  if (existsSync(compiledPath)) {
    return readFileSync(compiledPath, 'utf8');
  }
  const tmpOut = makeTempDir('pharos-preload-compile-');
  const tscBin = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(
    process.execPath,
    [tscBin, '-p', join(desktopDir, 'tsconfig.preload.json'), '--outDir', tmpOut],
    { cwd: desktopDir, encoding: 'utf8' },
  );
  return readFileSync(join(tmpOut, 'preload.js'), 'utf8');
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn().catch(() => {});
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('runtime version enforcement (Node 22.13+ / Electron 35+)', () => {
  it('validates semver tuples, Node 22.13+, and Electron 35+ versions', () => {
    expect(parseSemverTuple('v22.14.0')).toEqual([22, 14, 0]);
    expect(parseSemverTuple('45.7.0-beta.1')).toEqual([45, 7, 0]);
    expect(parseSemverTuple('not-a-version')).toBeNull();

    expect(isSupportedNodeVersion('22.12.9')).toBe(false);
    expect(isSupportedNodeVersion('20.18.0')).toBe(false);
    expect(isSupportedNodeVersion('22.13.0')).toBe(true);
    expect(isSupportedNodeVersion('22.16.0')).toBe(true);
    expect(isSupportedNodeVersion('24.22.0')).toBe(true);
    expect(isSupportedNodeVersion('26.10.0')).toBe(true);

    expect(isSupportedElectronVersion('34.5.0')).toBe(false);
    expect(isSupportedElectronVersion('35.0.0')).toBe(true);
    expect(isSupportedElectronVersion('45.7.0')).toBe(true);
  });

  it('throws actionable errors on unsupported Node or Electron runtimes', () => {
    expect(() =>
      assertSupportedDesktopRuntime({ node: '24.22.0', electron: '45.7.0' }),
    ).not.toThrow();
    expect(() => assertSupportedDesktopRuntime({ node: '22.12.0', electron: '45.7.0' })).toThrow(
      /Node\.js >= 22\.13\.0/,
    );
    expect(() => assertSupportedDesktopRuntime({ node: '22.14.0', electron: '34.2.0' })).toThrow(
      /Electron >= 35\.0\.0/,
    );
  });
});

describe('URL, navigation, permission, webContents wiring, and BrowserWindow security guards', () => {
  const appOrigin = 'http://127.0.0.1:4310';

  it('allows only exact same-origin credential-free navigation inside the main window', () => {
    expect(isAllowedAppNavigation('http://127.0.0.1:4310/', appOrigin)).toBe(true);
    expect(
      isAllowedAppNavigation('http://127.0.0.1:4310/projects/prj_1?view=list#top', appOrigin),
    ).toBe(true);
    expect(isAllowedAppNavigation('http://127.0.0.1:4310/reports/doc_1', appOrigin)).toBe(true);

    // Reject cross-origin, port mismatch, host mismatch, embedded credentials, and non-HTTP schemes
    expect(isAllowedAppNavigation('http://127.0.0.1:4311/', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('http://localhost:4310/', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('https://127.0.0.1:4310/', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('https://pharos.zuboto.com/', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('https://evil.example/', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('http://user:pass@127.0.0.1:4310/', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('file:///etc/passwd', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('javascript:alert(1)', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('data:text/html,<script>alert(1)</script>', appOrigin)).toBe(
      false,
    );
    expect(isAllowedAppNavigation('smb://fileserver/share', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('about:blank', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('http://127.0.0.1:4310/\nLocation: evil', appOrigin)).toBe(false);
    expect(isAllowedAppNavigation('', appOrigin)).toBe(false);
  });

  it('strictly limits shell.openExternal to credential-free http: and https: URLs', () => {
    expect(isSafeExternalUrl('https://pharos.zuboto.com/docs')).toBe(true);
    expect(isSafeExternalUrl('http://127.0.0.1:4310/api/backup')).toBe(true);

    expect(isSafeExternalUrl('file:///Users/demo/secret.txt')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(document.domain)')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,<h1>hi</h1>')).toBe(false);
    expect(isSafeExternalUrl('smb://10.0.0.5/share/payload.exe')).toBe(false);
    expect(isSafeExternalUrl('ftp://example.com/file')).toBe(false);
    expect(isSafeExternalUrl('ms-msdt:/id PCWDiagnostic')).toBe(false);
    expect(isSafeExternalUrl('vscode://file/etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('mailto:test@example.com')).toBe(false);
    expect(isSafeExternalUrl('https://trusted.example@evil.example/')).toBe(false);
    expect(isSafeExternalUrl('https://example.com/\r\nfoo')).toBe(false);
    expect(isSafeExternalUrl('not-a-url')).toBe(false);
  });

  it('always denies pop-up BrowserWindows and only forwards safe external http(s) URLs', () => {
    expect(decideWindowOpenAction('https://pharos.zuboto.com', appOrigin)).toEqual({
      action: 'deny',
      openExternalUrl: 'https://pharos.zuboto.com',
    });
    expect(decideWindowOpenAction('javascript:alert(1)', appOrigin)).toEqual({ action: 'deny' });
    expect(decideWindowOpenAction('file:///etc/hosts', appOrigin)).toEqual({ action: 'deny' });
    expect(decideWindowOpenAction('smb://attacker/share', appOrigin)).toEqual({ action: 'deny' });
  });

  it('extracts navigation URLs across legacy and modern Electron callback signatures', () => {
    expect(extractNavigationUrl({}, 'https://example.com')).toBe('https://example.com');
    expect(extractNavigationUrl({}, { url: 'https://example.com/b' })).toBe('https://example.com/b');
    expect(extractNavigationUrl({ url: 'https://example.com/c' })).toBe('https://example.com/c');
    expect(extractNavigationUrl(undefined, undefined)).toBe('');
  });

  it('only grants clipboard-sanitized-write permission to the active app origin', () => {
    expect(
      isAllowedPermissionRequest('clipboard-sanitized-write', 'http://127.0.0.1:4310/', appOrigin),
    ).toBe(true);
    expect(
      isAllowedPermissionRequest('clipboard-sanitized-write', 'https://evil.example/', appOrigin),
    ).toBe(false);
    expect(isAllowedPermissionRequest('media', 'http://127.0.0.1:4310/', appOrigin)).toBe(false);
    expect(isAllowedPermissionRequest('geolocation', 'http://127.0.0.1:4310/', appOrigin)).toBe(
      false,
    );
    expect(isAllowedPermissionRequest('notifications', 'http://127.0.0.1:4310/', appOrigin)).toBe(
      false,
    );
  });

  it('wires WebContents event guards cleanly for webview, navigation, redirect, pop-ups, and permissions', () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const captured: {
      windowOpenHandler: ((details: { url: string }) => { action: 'deny' }) | null;
      permissionHandler:
        | ((
            wc: unknown,
            permission: string,
            cb: (granted: boolean) => void,
            details: { requestingUrl?: string },
          ) => void)
        | null;
      permissionCheckHandler:
        | ((wc: unknown, permission: string, requestingOrigin: string) => boolean)
        | null;
    } = {
      windowOpenHandler: null,
      permissionHandler: null,
      permissionCheckHandler: null,
    };
    const openedExternal: string[] = [];

    const mockContents: GuardableWebContents = {
      session: {
        setPermissionRequestHandler(handler) {
          captured.permissionHandler = handler;
        },
        setPermissionCheckHandler(handler) {
          captured.permissionCheckHandler = handler;
        },
      },
      setWindowOpenHandler(handler) {
        captured.windowOpenHandler = handler;
      },
      on(event, listener) {
        listeners.set(event, listener as (...args: unknown[]) => void);
      },
    };

    wireWebContentsSecurityGuards(mockContents, {
      getAppOrigin: () => appOrigin,
      openExternal: (url) => openedExternal.push(url),
    });

    // 1. <webview> attachment is prevented
    let prevented = false;
    listeners.get('will-attach-webview')?.({ preventDefault: () => (prevented = true) });
    expect(prevented).toBe(true);

    // 2. Pop-ups are always denied; only http(s) forwarded to openExternal
    expect(captured.windowOpenHandler?.({ url: 'https://pharos.zuboto.com' })).toEqual({
      action: 'deny',
    });
    expect(captured.windowOpenHandler?.({ url: 'file:///etc/passwd' })).toEqual({
      action: 'deny',
    });
    expect(openedExternal).toEqual(['https://pharos.zuboto.com']);

    // 3. will-navigate allows appOrigin and blocks external / unsafe schemes
    let navPrevented = false;
    listeners.get('will-navigate')?.(
      { preventDefault: () => (navPrevented = true) } as GuardableEvent,
      'http://127.0.0.1:4310/projects/prj_1',
    );
    expect(navPrevented).toBe(false);

    listeners.get('will-navigate')?.(
      { preventDefault: () => (navPrevented = true) } as GuardableEvent,
      'https://pharos.zuboto.com/guide',
    );
    expect(navPrevented).toBe(true);
    expect(openedExternal).toEqual(['https://pharos.zuboto.com', 'https://pharos.zuboto.com/guide']);

    navPrevented = false;
    listeners.get('will-navigate')?.(
      { preventDefault: () => (navPrevented = true) } as GuardableEvent,
      'javascript:alert(1)',
    );
    expect(navPrevented).toBe(true);
    expect(openedExternal).toHaveLength(2);

    // 4. will-redirect blocks cross-origin subframe redirect without opening external browser
    let redirectPrevented = false;
    listeners.get('will-redirect')?.(
      { preventDefault: () => (redirectPrevented = true) } as GuardableEvent,
      { url: 'https://evil.example/bounce', isMainFrame: false },
    );
    expect(redirectPrevented).toBe(true);
    expect(openedExternal).toHaveLength(2);

    // 5. Permission request & check handlers grant ONLY clipboard-sanitized-write from exact appOrigin
    const grantedResults: boolean[] = [];
    captured.permissionHandler?.({}, 'clipboard-sanitized-write', (g) => grantedResults.push(g), {
      requestingUrl: 'http://127.0.0.1:4310/',
    });
    captured.permissionHandler?.({}, 'media', (g) => grantedResults.push(g), {
      requestingUrl: 'http://127.0.0.1:4310/',
    });
    expect(grantedResults).toEqual([true, false]);

    expect(captured.permissionCheckHandler).toBeTypeOf('function');
    expect(
      captured.permissionCheckHandler?.({}, 'clipboard-sanitized-write', 'http://127.0.0.1:4310'),
    ).toBe(true);
    expect(
      captured.permissionCheckHandler?.({}, 'clipboard-sanitized-write', 'http://localhost:4310'),
    ).toBe(false);
    expect(
      captured.permissionCheckHandler?.({}, 'clipboard-sanitized-write', 'https://evil.example'),
    ).toBe(false);
    expect(captured.permissionCheckHandler?.({}, 'clipboard-sanitized-write', 'null')).toBe(false);
    expect(captured.permissionCheckHandler?.({}, 'clipboard-sanitized-write', '')).toBe(false);
    expect(captured.permissionCheckHandler?.({}, 'media', 'http://127.0.0.1:4310')).toBe(false);
    expect(captured.permissionCheckHandler?.({}, 'geolocation', 'http://127.0.0.1:4310')).toBe(
      false,
    );
    expect(captured.permissionCheckHandler?.({}, 'notifications', 'http://127.0.0.1:4310')).toBe(
      false,
    );
  });

  it('enforces loopback-only host binding and hardened BrowserWindow webPreferences', () => {
    expect(normalizeDesktopHost(undefined)).toBe('127.0.0.1');
    expect(normalizeDesktopHost('localhost')).toBe('localhost');
    expect(normalizeDesktopHost('::1')).toBe('::1');
    expect(() => normalizeDesktopHost('0.0.0.0')).toThrow(/loopback/i);
    expect(() => normalizeDesktopHost('192.168.1.50')).toThrow(/loopback/i);

    expect(parsePreferredPort(4310)).toBe(4310);
    expect(parsePreferredPort(0)).toBe(0);
    expect(() => parsePreferredPort(-1)).toThrow(/Invalid desktop port/);
    expect(() => parsePreferredPort('abc')).toThrow(/Invalid desktop port/);

    const winOpts = buildBrowserWindowOptions('/app/dist/preload.cjs', {
      width: 1440,
      height: 900,
      x: 100,
      y: 80,
      isMaximized: false,
    });
    expect(winOpts.webPreferences).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: '/app/dist/preload.cjs',
    });
  });
});

describe('window state, display clamping, quit coordinator, menu spec, and sandboxed preload', () => {
  it('sanitizes corrupt bounds, clamps off-screen windows to connected displays, and round-trips window-state.json', () => {
    expect(sanitizeWindowState(null)).toEqual({
      width: DEFAULT_WINDOW_BOUNDS.width,
      height: DEFAULT_WINDOW_BOUNDS.height,
      isMaximized: false,
    });
    expect(
      sanitizeWindowState({ width: 100, height: -50, x: Number.NaN, y: 40, isMaximized: true }),
    ).toEqual({
      width: DEFAULT_WINDOW_BOUNDS.minWidth,
      height: DEFAULT_WINDOW_BOUNDS.minHeight,
      isMaximized: true,
    });

    const laptopDisplay = [{ x: 0, y: 25, width: 1440, height: 875 }];
    // Previously saved on a disconnected external monitor at x=2500 -> drops x/y and clamps height
    const restoredOffScreen = clampWindowStateToDisplays(
      { width: 1600, height: 1000, x: 2500, y: 100, isMaximized: false },
      laptopDisplay,
    );
    expect(restoredOffScreen).toEqual({
      width: 1440,
      height: 875,
      isMaximized: false,
    });

    // Title bar above menu bar (y=0 on display starting at y=25) -> clamped into visible area
    const clampedTop = clampWindowStateToDisplays(
      { width: 1200, height: 800, x: 80, y: 0, isMaximized: false },
      laptopDisplay,
    );
    expect(clampedTop).toEqual({
      width: 1200,
      height: 800,
      x: 80,
      y: 25,
      isMaximized: false,
    });

    const dir = makeTempDir('pharos-winstate-');
    const stateFile = join(dir, 'nested', 'window-state.json');
    expect(loadWindowState(stateFile).width).toBe(DEFAULT_WINDOW_BOUNDS.width);

    saveWindowState(stateFile, { width: 1420, height: 920, x: 120, y: 90, isMaximized: false });
    expect(loadWindowState(stateFile)).toEqual({
      width: 1420,
      height: 920,
      x: 120,
      y: 90,
      isMaximized: false,
    });

    writeFileSync(stateFile, '{not valid json', 'utf8');
    expect(loadWindowState(stateFile).width).toBe(DEFAULT_WINDOW_BOUNDS.width);
  });

  it('coordinates before-quit cleanly across duplicate quit events without double-shutdown', async () => {
    let resolveShutdown!: () => void;
    let shutdownCalls = 0;
    let quitCalls = 0;

    const handler = createBeforeQuitHandler(
      () => {
        shutdownCalls += 1;
        return new Promise<void>((resolvePromise) => {
          resolveShutdown = resolvePromise;
        });
      },
      () => {
        quitCalls += 1;
      },
    );

    // First before-quit prevents exit and starts async shutdown
    let prevented1 = false;
    handler({ preventDefault: () => (prevented1 = true) });
    expect(prevented1).toBe(true);
    expect(shutdownCalls).toBe(1);
    expect(quitCalls).toBe(0);

    // Second before-quit while still shutting down ALSO prevents exit and does not re-run shutdown
    let prevented2 = false;
    handler({ preventDefault: () => (prevented2 = true) });
    expect(prevented2).toBe(true);
    expect(shutdownCalls).toBe(1);
    expect(quitCalls).toBe(0);

    // Once shutdown resolves, quit() is triggered and subsequent before-quit lets Electron exit
    resolveShutdown();
    await new Promise((r) => setTimeout(r, 10));
    expect(quitCalls).toBe(1);

    let prevented3 = false;
    handler({ preventDefault: () => (prevented3 = true) });
    expect(prevented3).toBe(false);

    // Install-mode before-quit runs graceful shutdown once, then calls onInstallQuitFn (app.quit)
    // instead of app.exit(0) so Squirrel.Mac / NSIS update handoff completes cleanly.
    let installShutdownCalls = 0;
    let normalExitCalls = 0;
    let installQuitCalls = 0;
    const installHandler = createBeforeQuitHandler(
      async () => {
        installShutdownCalls += 1;
      },
      () => {
        normalExitCalls += 1;
      },
      () => {
        installQuitCalls += 1;
      },
      () => true,
    );
    let preventedInstall = false;
    installHandler({ preventDefault: () => (preventedInstall = true) });
    expect(preventedInstall).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(installShutdownCalls).toBe(1);
    expect(normalExitCalls).toBe(0);
    expect(installQuitCalls).toBe(1);

    let preventedAfterInstall = false;
    installHandler({ preventDefault: () => (preventedAfterInstall = true) });
    expect(preventedAfterInstall).toBe(false);
  });

  it('builds native menu specs with Agent Setup, opt-in updates, Pharos actions, and zero duplicate shortcuts', () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      const menu = buildDesktopMenuSpec({
        platform,
        mcpUrl: 'http://127.0.0.1:4310/mcp',
        appUrl: 'http://127.0.0.1:4310',
        homeDir: '/tmp/pharos-home',
      });
      const allItems = menu.flatMap((s) => s.items);
      const accelerators = allItems
        .map((i) => i.accelerator)
        .filter((a): a is string => Boolean(a));
      expect(new Set(accelerators).size).toBe(accelerators.length);

      const roles = allItems
        .map((i) => i.role)
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      // View must not duplicate Workspace's CmdOrCtrl+R reload shortcut
      expect(roles).not.toContain('reload');

      const actions = allItems.map((i) => i.action).filter(Boolean);
      expect(actions).toContain('setup-agents');
      expect(actions).toContain('check-updates');
      expect(actions).toContain('toggle-auto-updates');

      // Opt-in automatic update check MUST default to unchecked (false)
      const autoToggle = allItems.find((i) => i.action === 'toggle-auto-updates');
      expect(autoToggle?.type).toBe('checkbox');
      expect(autoToggle?.checked).toBe(false);
    }

    const macOptedIn = buildDesktopMenuSpec({
      platform: 'darwin',
      mcpUrl: 'http://127.0.0.1:4310/mcp',
      appUrl: 'http://127.0.0.1:4310',
      homeDir: '/tmp/pharos-home',
      checkUpdatesOnStartup: true,
    });
    expect(macOptedIn.map((s) => s.id)).toEqual(['app', 'workspace', 'edit', 'view', 'window']);
    const macApp = macOptedIn.find((s) => s.id === 'app')!;
    expect(macApp.items.find((i) => i.action === 'check-updates')?.label).toContain('Check for Updates');
    expect(macApp.items.find((i) => i.action === 'toggle-auto-updates')?.checked).toBe(true);

    const macWorkspace = macOptedIn.find((s) => s.id === 'workspace')!;
    expect(macWorkspace.items.map((i) => i.action).filter(Boolean)).toEqual([
      'setup-agents',
      'copy-mcp-url',
      'create-backup',
      'open-data-folder',
      'open-in-browser',
      'check-health',
      'reload',
    ]);
    expect(macWorkspace.items.find((i) => i.action === 'copy-mcp-url')?.label).toContain(
      'http://127.0.0.1:4310/mcp',
    );
  });

  it('compiles preload as sandbox-compatible CJS exposing only frozen read-only metadata', () => {
    const bridgeInfo = createDesktopBridgeInfo(
      { electron: '45.7.0', node: '24.22.0', chrome: '156.0.0.0' },
      'darwin',
    );
    expect(Object.isFrozen(bridgeInfo)).toBe(true);
    expect(Object.isFrozen(bridgeInfo.versions)).toBe(true);
    expect(bridgeInfo.isDesktop).toBe(true);

    // Works even when Vitest runs prior to `pnpm build` (compiles src/preload.ts into temp dir)
    const preloadCode = loadOrCompilePreloadSource();
    expect(preloadCode).not.toMatch(/\bexports\b/);
    expect(preloadCode).not.toMatch(/\bimport\s|\bexport\s/);
    expect(preloadCode).not.toContain('ipcRenderer');

    // Execute inside an isolated VM context mimicking Electron's sandbox:true preload environment
    // (ONLY require('electron') and process — NO exports, NO module, NO fs)
    const exposed = new Map<string, unknown>();
    const sandbox = {
      require: (id: string) => {
        if (id !== 'electron') {
          throw new Error(`Sandboxed preload attempted forbidden require("${id}")`);
        }
        return {
          contextBridge: {
            exposeInMainWorld: (key: string, value: unknown) => {
              exposed.set(key, value);
            },
          },
        };
      },
      process: {
        platform: 'darwin',
        versions: {
          electron: '45.7.0',
          node: '24.22.0',
          chrome: '156.0.8078.48',
        },
      },
    };
    vm.runInNewContext(preloadCode, sandbox);

    expect([...exposed.keys()]).toEqual(['pharosDesktop']);
    const api = exposed.get('pharosDesktop') as {
      isDesktop: boolean;
      platform: string;
      versions: { electron: string; node: string; chrome: string };
    };
    expect(api).toEqual({
      isDesktop: true,
      platform: 'darwin',
      versions: {
        electron: '45.7.0',
        node: '24.22.0',
        chrome: '156.0.8078.48',
      },
    });
    expect(Object.isFrozen(api)).toBe(true);
    expect(Object.isFrozen(api.versions)).toBe(true);
  });
});

describe('loopback server bootstrap, bounded shutdown, attach/embed lifecycle & port conflicts', () => {
  it('starts an embedded loopback server with static UI, creates backups, and closes cleanly', async () => {
    const homeDir = makeTempDir('pharos-desktop-home-');
    const staticDir = makeStaticFixtureDir();

    const session: DesktopSession = await resolveOrStartDesktopServer({
      preferredPort: 0,
      homeDir,
      staticDir,
      seed: false,
      logger: silentLogger,
    });
    cleanups.push(() => session.close());

    expect(session.mode).toBe('embedded');
    expect(session.ownsServer).toBe(true);
    expect(session.host).toBe('127.0.0.1');
    expect(session.port).toBeGreaterThan(0);
    expect(session.mcpUrl).toBe(`${session.url}/mcp`);

    const htmlRes = await fetch(session.url);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('Pharos Desktop Fixture');

    const health = await checkDesktopHealth(session);
    expect(health.healthy).toBe(true);
    expect(health.mode).toBe('embedded');
    expect(health.toolCount).toBe(8);

    const backup = await createDesktopBackup(session);
    expect(existsSync(backup.backupFile)).toBe(true);
    expect(backup.totalBackups).toBeGreaterThanOrEqual(1);

    await session.close();
    await session.close();

    const afterClose = await probeLocalPharosHealth(session.url, { timeoutMs: 500 });
    expect(afterClose.reachable).toBe(false);
  });

  it('completes embedded shutdown within timeout even when a client keeps an HTTP connection open', async () => {
    const homeDir = makeTempDir('pharos-desktop-linger-');
    const staticDir = makeStaticFixtureDir();

    const session = await resolveOrStartDesktopServer({
      preferredPort: 0,
      homeDir,
      staticDir,
      seed: false,
      shutdownTimeoutMs: 250,
      logger: silentLogger,
    });
    cleanups.push(() => session.close());

    // Open BOTH a live SSE stream AND an unfinished HTTP/1.1 request socket that blocks server.close()
    const openReq = await new Promise<ReturnType<typeof httpGet>>((resolvePromise, rejectPromise) => {
      const req = httpGet(`${session.url}/api/events`, (res) => {
        expect(res.statusCode).toBe(200);
        resolvePromise(req);
      });
      req.on('error', () => {
        // Expected when server force-closes connections on shutdown
      });
      req.once('error', rejectPromise);
    });
    const serverReceivedInFlight = new Promise<void>((resolvePromise) => {
      session.ownedServer!.handle.server.once('request', () => resolvePromise());
    });
    const lingeringSocket = await new Promise<ReturnType<typeof createConnection>>(
      (resolvePromise, rejectPromise) => {
        const sock = createConnection({ host: '127.0.0.1', port: session.port }, () => {
          sock.write('POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000\r\n\r\n{');
          resolvePromise(sock);
        });
        sock.on('error', () => {});
        sock.once('error', rejectPromise);
      },
    );
    await serverReceivedInFlight;
    cleanups.push(async () => {
      openReq.destroy();
      lingeringSocket.destroy();
    });

    const startMs = Date.now();
    await session.close();
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBeGreaterThanOrEqual(200);
    expect(elapsedMs).toBeLessThan(2000);

    const afterClose = await probeLocalPharosHealth(session.url, { timeoutMs: 500 });
    expect(afterClose.reachable).toBe(false);
  });

  it('attaches read-only to an already-running local Pharos server, backs up via GET /api/backup, and never closes external server on quit', async () => {
    const homeDir = makeTempDir('pharos-external-home-');
    const staticDir = makeStaticFixtureDir();

    const external: StartedPharosServer = await startPharosServer({
      host: '127.0.0.1',
      port: 0,
      homeDir,
      staticDir,
      seed: false,
      registerSignalHandlers: false,
      logger: silentLogger,
    });
    cleanups.push(() => external.close());

    const session = await resolveOrStartDesktopServer({
      preferredPort: external.info.port,
      homeDir,
      staticDir,
      logger: silentLogger,
    });
    cleanups.push(() => session.close());

    expect(session.mode).toBe('attached');
    expect(session.ownsServer).toBe(false);
    expect(session.port).toBe(external.info.port);
    expect(session.url).toBe(external.info.url);

    // Backup in attached mode requests GET /api/backup from the owning server
    const backup = await createDesktopBackup(session);
    expect(existsSync(backup.backupFile)).toBe(true);
    const magic = readFileSync(backup.backupFile).subarray(0, 16).toString('ascii');
    expect(magic).toBe('SQLite format 3\0');

    // Closing desktop session must NOT stop the user's external server
    await session.close();
    const stillUp = await probeLocalPharosHealth(external.info.url);
    expect(stillUp.compatible).toBe(true);
  });

  it('falls back to an ephemeral loopback port when preferredPort is occupied by a non-Pharos server', async () => {
    const homeDir = makeTempDir('pharos-conflict-home-');
    const staticDir = makeStaticFixtureDir();

    const { server: blocker, port: busyPort } = await listenRawHttpServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not pharos');
    });
    cleanups.push(() => closeRawHttpServer(blocker));

    const session = await resolveOrStartDesktopServer({
      preferredPort: busyPort,
      homeDir,
      staticDir,
      seed: false,
      logger: silentLogger,
    });
    cleanups.push(() => session.close());

    expect(session.mode).toBe('embedded');
    expect(session.ownsServer).toBe(true);
    expect(session.port).not.toBe(busyPort);
    expect(session.port).toBeGreaterThan(0);

    const health = await checkDesktopHealth(session);
    expect(health.healthy).toBe(true);
    expect(health.toolCount).toBe(8);
  });

  it('does not attach to an auth-gated or mismatched-workspace local server and starts an isolated embedded server instead', async () => {
    const externalHomeA = makeTempDir('pharos-workspace-a-');
    const desktopHomeB = makeTempDir('pharos-workspace-b-');
    const staticDir = makeStaticFixtureDir();

    const externalA = await startPharosServer({
      host: '127.0.0.1',
      port: 0,
      homeDir: externalHomeA,
      staticDir,
      seed: false,
      registerSignalHandlers: false,
      logger: silentLogger,
    });
    cleanups.push(() => externalA.close());

    const sessionB = await resolveOrStartDesktopServer({
      preferredPort: externalA.info.port,
      homeDir: desktopHomeB,
      staticDir,
      seed: false,
      logger: silentLogger,
    });
    cleanups.push(() => sessionB.close());

    expect(sessionB.mode).toBe('embedded');
    expect(sessionB.port).not.toBe(externalA.info.port);
    expect(sessionB.homeDir).toBe(resolve(desktopHomeB));

    const authHome = makeTempDir('pharos-auth-home-');
    const authServer = await startPharosServer({
      host: '127.0.0.1',
      port: 0,
      homeDir: authHome,
      staticDir,
      seed: false,
      authToken: 'test-secret-token-1234',
      registerSignalHandlers: false,
      logger: silentLogger,
    });
    cleanups.push(() => authServer.close());

    const sessionNoAuth = await resolveOrStartDesktopServer({
      preferredPort: authServer.info.port,
      homeDir: desktopHomeB,
      staticDir,
      seed: false,
      logger: silentLogger,
    });
    cleanups.push(() => sessionNoAuth.close());

    expect(sessionNoAuth.mode).toBe('embedded');
    expect(sessionNoAuth.port).not.toBe(authServer.info.port);
  });

  it('resolves static bundle across staged, extraResources, and monorepo layouts', () => {
    const fakeBundle = makeTempDir('pharos-layout-');
    const fakeDist = join(fakeBundle, 'dist');
    const fakeWeb = join(fakeBundle, 'web');
    mkdirSync(fakeDist, { recursive: true });
    mkdirSync(fakeWeb, { recursive: true });
    writeFileSync(join(fakeWeb, 'index.html'), '<html>staged</html>');

    expect(resolveDesktopStaticDir({ moduleDir: fakeDist })).toBe(fakeWeb);
  });
});

describe('opt-in updates, preferences, semver, electron-updater, and in-app agent setup', () => {
  it('persists desktop preferences with checkUpdatesOnStartup defaulting to false and refusing symlinks', () => {
    expect(DEFAULT_DESKTOP_PREFERENCES).toEqual({ checkUpdatesOnStartup: false });
    expect(sanitizeDesktopPreferences(null)).toEqual({ checkUpdatesOnStartup: false });
    expect(sanitizeDesktopPreferences({ checkUpdatesOnStartup: 'yes' })).toEqual({
      checkUpdatesOnStartup: false,
    });
    expect(sanitizeDesktopPreferences({ checkUpdatesOnStartup: true })).toEqual({
      checkUpdatesOnStartup: true,
    });

    const dir = makeTempDir('pharos-prefs-');
    const prefsFile = join(dir, 'nested', 'desktop-preferences.json');
    expect(loadDesktopPreferences(prefsFile)).toEqual({ checkUpdatesOnStartup: false });

    expect(saveDesktopPreferences(prefsFile, { checkUpdatesOnStartup: true })).toBe(true);
    expect(loadDesktopPreferences(prefsFile)).toEqual({ checkUpdatesOnStartup: true });

    writeFileSync(prefsFile, '{corrupt', 'utf8');
    expect(loadDesktopPreferences(prefsFile)).toEqual({ checkUpdatesOnStartup: false });

    // Refuse reading or overwriting a symlinked preferences file and report failure explicitly
    const targetFile = join(dir, 'outside.json');
    writeFileSync(targetFile, JSON.stringify({ checkUpdatesOnStartup: true }), 'utf8');
    const linkFile = join(dir, 'prefs-link.json');
    symlinkSync(targetFile, linkFile);
    expect(loadDesktopPreferences(linkFile)).toEqual({ checkUpdatesOnStartup: false });
    expect(saveDesktopPreferences(linkFile, { checkUpdatesOnStartup: false })).toBe(false);
    expect(JSON.parse(readFileSync(targetFile, 'utf8'))).toEqual({ checkUpdatesOnStartup: true });
  });

  it('compares strict SemVer 2.0.0 versions accurately (including BigInt prerelease & leading-zero rejection) and restricts release URLs', () => {
    expect(compareSemver('0.4.0', '0.3.0')).toBe(1);
    expect(compareSemver('v0.4.0', '0.4.0')).toBe(0);
    expect(compareSemver('0.3.0', '0.4.0')).toBe(-1);
    expect(compareSemver('0.4.0', '0.4.0-rc.1')).toBe(1);
    expect(compareSemver('0.4.0-rc.10', '0.4.0-rc.2')).toBe(1);
    expect(compareSemver('0.4.0-rc.1', '0.4.0-beta.9')).toBe(1);
    expect(compareSemver('0.4.0+build.12', '0.4.0')).toBe(0);
    expect(compareSemver('1.0.0-9007199254740993', '1.0.0-9007199254740992')).toBe(1);
    expect(compareSemver('01.0.0', '1.0.0')).toBeNull();
    expect(compareSemver('1.0.0-01', '1.0.0')).toBeNull();
    expect(compareSemver('1.0.0+', '1.0.0')).toBeNull();
    expect(compareSemver('not-semver', '0.4.0')).toBeNull();

    expect(isPrereleaseVersion('0.4.0-rc.1')).toBe(true);
    expect(isPrereleaseVersion('0.4.0')).toBe(false);

    expect(isApprovedReleaseUrl('https://github.com/zuboto-dev/pharos/releases')).toBe(true);
    expect(isApprovedReleaseUrl('https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0')).toBe(
      true,
    );
    expect(isApprovedReleaseUrl('http://github.com/zuboto-dev/pharos/releases')).toBe(false);
    expect(isApprovedReleaseUrl('https://evil.example/zuboto-dev/pharos/releases')).toBe(false);
    expect(isApprovedReleaseUrl('https://github.com/other-org/pharos/releases')).toBe(false);
    expect(isApprovedReleaseUrl('https://user:pass@github.com/zuboto-dev/pharos/releases')).toBe(
      false,
    );
    expect(isApprovedReleaseUrl('https://github.com:8443/zuboto-dev/pharos/releases')).toBe(false);
    expect(buildCanonicalReleaseUrl('v0.4.0')).toBe(
      'https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0',
    );
    expect(buildCanonicalReleaseUrl('bogus')).toBe(GITHUB_RELEASES_PAGE_URL);
  });

  it('honors PHAROS_DISABLE_UPDATE_CHECK without issuing any network or updater call', async () => {
    expect(isUpdateCheckDisabled({ PHAROS_DISABLE_UPDATE_CHECK: '1' })).toBe(true);
    expect(isUpdateCheckDisabled({ PHAROS_DISABLE_UPDATE_CHECK: 'true' })).toBe(true);
    expect(isUpdateCheckDisabled({})).toBe(false);

    let fetchCalled = false;
    let loaderCalled = false;
    const { result } = await checkForDesktopUpdates({
      currentVersion: '0.3.0',
      isPackaged: true,
      env: { PHAROS_DISABLE_UPDATE_CHECK: '1' },
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('should not fetch');
      },
      loadElectronUpdater: async () => {
        loaderCalled = true;
        return null;
      },
    });
    expect(result.status).toBe('disabled');
    expect(fetchCalled).toBe(false);
    expect(loaderCalled).toBe(false);
  });

  it('uses electron-updater with autoDownload=false, honors isUpdateAvailable & unsigned macOS gating, handles async install errors, and coalesces checks', async () => {
    const fakeResources = makeTempDir('pharos-updater-res-');
    writeFileSync(join(fakeResources, 'app-update.yml'), 'provider: github\nowner: zuboto-dev\nrepo: pharos\n');

    let checkCalls = 0;
    let downloadCalls = 0;
    let quitAndInstallArgs: unknown[] | null = null;
    let shouldFailDownload = false;
    let updaterEligible = true;
    let installSupport = true;
    const errorListeners: Array<(err: Error) => void> = [];

    const mockUpdater: ElectronAutoUpdaterLike = {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      allowPrerelease: true,
      allowDowngrade: true,
      async checkForUpdates() {
        checkCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return {
          isUpdateAvailable: updaterEligible,
          updateInfo: {
            version: '0.4.0',
            releaseName: 'Pharos v0.4.0',
            releaseDate: '2026-12-16T00:00:00.000Z',
            releaseNotes: '<p>Signed installers &amp; <b>1-click Agent Setup</b></p>',
          },
        };
      },
      async downloadUpdate() {
        downloadCalls += 1;
        if (shouldFailDownload) {
          throw new Error('Code signature validation failed');
        }
        return ['/tmp/Pharos-0.4.0.zip'];
      },
      quitAndInstall(isSilent, isForceRunAfter) {
        quitAndInstallArgs = [isSilent, isForceRunAfter];
      },
      on(_event, listener) {
        errorListeners.push(listener);
      },
      off(_event, listener) {
        const idx = errorListeners.indexOf(listener);
        if (idx !== -1) errorListeners.splice(idx, 1);
      },
    };

    const coordinator = createDesktopUpdateCoordinator({
      currentVersion: '0.3.0',
      isPackaged: true,
      resourcesPath: fakeResources,
      env: {},
      loadElectronUpdater: async () => mockUpdater,
      isInAppInstallSupported: () => installSupport,
    });

    // Concurrent clicks coalesce into a single electron-updater check
    const [r1, r2] = await Promise.all([coordinator.check(), coordinator.check()]);
    expect(checkCalls).toBe(1);
    expect(r1).toEqual(r2);
    expect(mockUpdater.autoDownload).toBe(false);
    expect(mockUpdater.autoInstallOnAppQuit).toBe(false);
    expect(mockUpdater.allowPrerelease).toBe(false);
    expect(mockUpdater.allowDowngrade).toBe(false);

    expect(r1).toMatchObject({
      status: 'update-available',
      currentVersion: '0.3.0',
      latestVersion: '0.4.0',
      releaseName: 'Pharos v0.4.0',
      releaseUrl: 'https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0',
      canInstallInApp: true,
      source: 'electron-updater',
    });
    if (r1.status === 'update-available') {
      expect(r1.notesSummary).not.toContain('<p>');
      expect(r1.notesSummary).toContain('Signed installers');
    }

    // Explicit user download + install + async error listener handoff
    const dl = await coordinator.download('0.4.0', 'https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0');
    expect(downloadCalls).toBe(1);
    expect(dl.ok).toBe(true);
    if (dl.ok) {
      let asyncErr: { msg: string; url: string } | null = null;
      const launch = dl.install((msg, url) => {
        asyncErr = { msg, url };
      });
      expect(launch.started).toBe(true);
      expect(quitAndInstallArgs).toEqual([false, true]);
      // Simulate async Squirrel/NSIS install error event emitted after quitAndInstall()
      errorListeners[0]?.(new Error('Squirrel code-signature rejected'));
      expect(asyncErr).toEqual({
        msg: 'Could not install the update automatically (Squirrel code-signature rejected). Download the installer from GitHub Releases instead.',
        url: 'https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0',
      });
      expect(errorListeners).toHaveLength(0);
    }

    // Unsigned / signature validation failure during download falls back cleanly to approved release page
    shouldFailDownload = true;
    const dlFail = await coordinator.download('0.4.0', 'https://evil.example/hijack');
    expect(dlFail.ok).toBe(false);
    if (!dlFail.ok) {
      expect(dlFail.message).toContain('Code signature validation failed');
      expect(dlFail.fallbackReleaseUrl).toBe(
        'https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0',
      );
    }

    // Honors electron-updater isUpdateAvailable=false (e.g. unsupported OS or staged rollout)
    updaterEligible = false;
    const ineligible = await coordinator.check();
    expect(ineligible).toEqual({
      status: 'up-to-date',
      currentVersion: '0.3.0',
      latestVersion: '0.3.0',
      source: 'electron-updater',
    });

    // Unsigned macOS bundle cleanly downgrades to browser release-page link (canInstallInApp=false)
    updaterEligible = true;
    installSupport = false;
    const unsignedMac = await coordinator.check();
    expect(unsignedMac).toMatchObject({
      status: 'update-available',
      latestVersion: '0.4.0',
      canInstallInApp: false,
      source: 'electron-updater',
    });
  });

  it('falls back to read-only GitHub Releases API when unpackaged and sanitizes untrusted html_url values', async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.4.0',
          name: 'Pharos v0.4.0',
          html_url: 'https://evil.example/phishing',
          body: 'Signed Desktop builds and 1-click Agent Setup.',
          published_at: '2026-12-16T08:00:00Z',
          draft: false,
          prerelease: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const { result } = await checkForDesktopUpdates({
      currentVersion: '0.3.0',
      isPackaged: false,
      env: {},
      fetchImpl: fetchMock,
    });
    expect(result).toEqual({
      status: 'update-available',
      currentVersion: '0.3.0',
      latestVersion: '0.4.0',
      releaseName: 'Pharos v0.4.0',
      releaseUrl: 'https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0',
      publishedAt: '2026-12-16T08:00:00Z',
      notesSummary: 'Signed Desktop builds and 1-click Agent Setup.',
      canInstallInApp: false,
      source: 'github-api',
    });

    // Rate-limit response produces a helpful error with safe GitHub Releases URL
    const rateLimited = await checkForDesktopUpdates({
      currentVersion: '0.3.0',
      isPackaged: false,
      env: {},
      fetchImpl: async () => new Response('rate limited', { status: 403 }),
    });
    expect(rateLimited.result).toEqual({
      status: 'error',
      currentVersion: '0.3.0',
      message: 'GitHub API rate limit reached. Open the Releases page in your browser to check.',
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    });

    // 404 reports an indeterminate unavailable error rather than claiming up-to-date
    const notFound = await checkForDesktopUpdates({
      currentVersion: '0.3.0',
      isPackaged: false,
      env: {},
      fetchImpl: async () => new Response('not found', { status: 404 }),
    });
    expect(notFound.result.status).toBe('error');

    // Already on latest version returns up-to-date
    const upToDate = await checkForDesktopUpdates({
      currentVersion: '0.4.0',
      isPackaged: false,
      env: {},
      fetchImpl: fetchMock,
    });
    expect(upToDate.result).toEqual({
      status: 'up-to-date',
      currentVersion: '0.4.0',
      latestVersion: '0.4.0',
      source: 'github-api',
    });
  });

  it('formats local agent names and inspects/connects agents over the loopback Pharos session', async () => {
    expect(formatDesktopAgentName('antigravity')).toBe('Antigravity');
    expect(formatDesktopAgentName('claude')).toBe('Claude Code');
    expect(formatDesktopAgentName('codex')).toBe('Codex');
    expect(formatDesktopAgentName('cursor')).toBe('Cursor');
    expect(formatDesktopAgentName('custom-cli')).toBe('custom-cli');

    const capturedRequests: Array<{ url: string; method: string; origin?: string; body?: string }> =
      [];
    const mockSession: DesktopSession = {
      mode: 'embedded',
      ownsServer: true,
      url: 'http://127.0.0.1:4310',
      origin: 'http://127.0.0.1:4310',
      mcpUrl: 'http://127.0.0.1:4310/mcp',
      port: 4310,
      host: '127.0.0.1',
      homeDir: '/tmp/pharos-home',
      version: '0.3.0',
      close: async () => {},
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      capturedRequests.push({
        url,
        method,
        ...(headers.get('origin') ? { origin: headers.get('origin')! } : {}),
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
      if (url.endsWith('/api/local-agents') && method === 'GET') {
        return new Response(
          JSON.stringify({
            available: true,
            detected: ['antigravity', 'claude', 'codex'],
            configured: ['antigravity'],
            hooks: { claude: { status: 'unregistered', detail: 'Not installed' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/local-agents/connect') && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            available: true,
            connected: ['claude', 'codex'],
            detected: ['antigravity', 'claude', 'codex'],
            configured: ['antigravity', 'claude', 'codex'],
            hooks: { claude: { status: 'installed', detail: 'Active' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const inspected = await inspectDesktopLocalAgents(mockSession, { fetchImpl: mockFetch });
    expect(inspected).toEqual({
      available: true,
      detected: ['antigravity', 'claude', 'codex'],
      configured: ['antigravity'],
      unconfigured: ['claude', 'codex'],
      hooks: { claude: { status: 'unregistered', detail: 'Not installed' } },
    });

    const connected = await connectDesktopLocalAgents(mockSession, inspected.unconfigured, {
      fetchImpl: mockFetch,
    });
    expect(connected.ok).toBe(true);
    expect(connected.connected).toEqual(['claude', 'codex']);
    expect(connected.unconfigured).toEqual([]);
    expect(capturedRequests[1]).toEqual({
      url: 'http://127.0.0.1:4310/api/local-agents/connect',
      method: 'POST',
      origin: 'http://127.0.0.1:4310',
      body: JSON.stringify({ agents: ['claude', 'codex'] }),
    });

    // Rejects malformed 200 payload missing ok: true / connected array
    await expect(
      connectDesktopLocalAgents(mockSession, ['claude'], {
        fetchImpl: async () =>
          new Response(JSON.stringify({ available: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      }),
    ).rejects.toThrow(/did not confirm local agent setup success/i);
  });
});

describe('packaging config, privacy invariants, and staging verification', () => {
  it('validates apps/desktop/package.json, electron-builder.yml, and staged package metadata contract', async () => {
    const pkg = JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8')) as {
      name: string;
      license: string;
      main: string;
      engines: { node: string; electron: string };
    };
    expect(pkg.name).toBe('@pharos/desktop');
    expect(pkg.license).toBe('Apache-2.0');
    expect(pkg.main).toBe('./dist/main.js');
    expect(pkg.engines.node).toContain('22.13');
    expect(pkg.engines.electron).toContain('35');

    const mod = (await import(pathToFileURL(stageScriptPath).href)) as {
      validateElectronBuilderConfig: (yaml: string) => { appId: string; electronVersion: string };
      validateMacEntitlementsPlist: (xml: string, label?: string) => void;
      assertSafeStageDir: (stageDir: string, rootDir?: string) => void;
      parseStageArgs: (argv: string[]) => { checkOnly: boolean; stageDir?: string; help: boolean };
      buildStagedPackageJson: (
        version: string,
        deps: Record<string, string>,
      ) => {
        main: string;
        license: string;
        dependencies: Record<string, string>;
      };
      verifyBuiltArtifacts: (rootDir?: string) => unknown;
    };

    const builderYaml = readFileSync(join(desktopDir, 'electron-builder.yml'), 'utf8');
    const meta = mod.validateElectronBuilderConfig(builderYaml);
    expect(meta.appId).toBe('com.zuboto.pharos');
    // Must pin an actively supported Electron release line (>= 43, well above 35 node:sqlite floor)
    expect(Number(meta.electronVersion.split('.')[0])).toBeGreaterThanOrEqual(43);
    expect(builderYaml).toContain('cd apps/desktop && npx --yes electron-builder@26.0.12 --config electron-builder.yml');

    // Validate minimal macOS Hardened Runtime entitlements plists and reject unsafe relaxations
    const mainPlist = readFileSync(join(desktopDir, 'build', 'entitlements.mac.plist'), 'utf8');
    const inheritPlist = readFileSync(
      join(desktopDir, 'build', 'entitlements.mac.inherit.plist'),
      'utf8',
    );
    expect(() => mod.validateMacEntitlementsPlist(mainPlist)).not.toThrow();
    expect(() => mod.validateMacEntitlementsPlist(inheritPlist)).not.toThrow();
    expect(() =>
      mod.validateMacEntitlementsPlist(
        mainPlist.replace(
          '</dict>',
          '<key>com.apple.security.get-task-allow</key><true/></dict>',
        ),
      ),
    ).toThrow(/get-task-allow/);
    expect(() =>
      mod.validateMacEntitlementsPlist(
        mainPlist.replace(
          '</dict>',
          '<key>com.apple.security.cs.disable-library-validation</key><true/></dict>',
        ),
      ),
    ).toThrow(/disable-library-validation/);

    // Reject EOL or unsupported Electron versions, wrong appId, missing entitlements/asarUnpack/publish
    expect(() =>
      mod.validateElectronBuilderConfig(
        builderYaml.replace(/^electronVersion:.*$/m, 'electronVersion: "35.7.5"'),
      ),
    ).toThrow(/actively supported release/);
    expect(() =>
      mod.validateElectronBuilderConfig(
        builderYaml.replace(/^appId:.*$/m, 'appId: com.example.wrong'),
      ),
    ).toThrow(/com\.zuboto\.pharos/);
    expect(() =>
      mod.validateElectronBuilderConfig(builderYaml.replace(/^\s*entitlements:.*$/m, '')),
    ).toThrow(/entitlements\.mac\.plist/);
    expect(() =>
      mod.validateElectronBuilderConfig(builderYaml.replace(/skills\/\*\*/g, 'other/**')),
    ).toThrow(/asarUnpack/);
    expect(() =>
      mod.validateElectronBuilderConfig(builderYaml.replace(/provider:\s*github/, 'provider: generic')),
    ).toThrow(/GitHub publish metadata/);

    // Verify staged package.json always populates concrete dependencies and rejects workspace:*
    const stagedPkg = mod.buildStagedPackageJson('0.3.0', {
      zod: '4.6.5',
      '@pharos/server': '0.3.0',
    });
    expect(Object.keys(stagedPkg.dependencies)).toEqual(['@pharos/server', 'zod']);
    expect(() =>
      mod.buildStagedPackageJson('0.3.0', { '@pharos/server': 'workspace:*' }),
    ).toThrow(/concrete version/);

    // Verify missing build artifacts produce an actionable error
    const emptyRoot = makeTempDir('pharos-empty-repo-');
    expect(() => mod.verifyBuiltArtifacts(emptyRoot)).toThrow(/Run "pnpm build" first/);

    // Guard unsafe --stage-dir targets
    expect(() => mod.assertSafeStageDir(repoRoot, repoRoot)).toThrow(/repository root/i);
    expect(() => mod.assertSafeStageDir(homedir(), repoRoot)).toThrow(/home or temp root/i);
    expect(() => mod.assertSafeStageDir(tmpdir(), repoRoot)).toThrow(/home or temp root/i);

    const unrelated = makeTempDir('pharos-unrelated-desktop-stage-');
    writeFileSync(join(unrelated, 'keep.txt'), 'do not wipe');
    expect(() => mod.assertSafeStageDir(unrelated, repoRoot)).toThrow(/non-empty directory/i);

    expect(() => mod.parseStageArgs(['--stage-dir'])).toThrow(/Missing value/);
    expect(() => mod.parseStageArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  it('embeds only approved public domains and loopback addresses across apps/desktop and docs/DESKTOP-APP.md', () => {
    const privateLanIp =
      /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/;
    const allowedHosts = new Set([
      'pharos.zuboto.com',
      'github.com',
      'api.github.com',
      '127.0.0.1',
      'localhost',
    ]);

    const filesToScan = [
      join(desktopDir, 'package.json'),
      join(desktopDir, 'electron-builder.yml'),
      join(desktopDir, 'src', 'main.ts'),
      join(desktopDir, 'src', 'preload.ts'),
      join(desktopDir, 'src', 'runtime.ts'),
      join(desktopDir, 'src', 'updates.ts'),
      join(desktopDir, 'src', 'electron-types.d.ts'),
      join(desktopDir, 'scripts', 'finalize-preload.mjs'),
      join(desktopDir, 'scripts', 'stage-desktop.mjs'),
      join(repoRoot, 'docs', 'DESKTOP-APP.md'),
    ];

    for (const file of filesToScan) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Private LAN IP found in ${file}`).not.toMatch(privateLanIp);
      for (const match of content.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)) {
        const host = match[1]!;
        expect(allowedHosts.has(host), `Unexpected non-approved host "${host}" in ${file}`).toBe(
          true,
        );
      }
    }

    for (const plistFile of [
      join(desktopDir, 'build', 'entitlements.mac.plist'),
      join(desktopDir, 'build', 'entitlements.mac.inherit.plist'),
    ]) {
      const content = readFileSync(plistFile, 'utf8');
      expect(content, `Private LAN IP found in ${plistFile}`).not.toMatch(privateLanIp);
    }
  });

  it.skipIf(!hasWorkspaceBuildOutputs())(
    'runs stage-desktop.mjs dry-run (--check-only), stages concrete runtime dependencies with 0 symlinks, and boots from isolated staged bundle',
    () => {
      const checkStdout = execFileSync(process.execPath, [stageScriptPath, '--check-only'], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      expect(checkStdout).toContain('appId=com.zuboto.pharos');
      expect(checkStdout).toContain('verified');

      const workDir = makeTempDir('pharos-desktop-stage-run-');
      const stageDir = join(workDir, 'stage');
      const stageStdout = execFileSync(
        process.execPath,
        [stageScriptPath, '--stage-dir', stageDir],
        {
          cwd: repoRoot,
          encoding: 'utf8',
        },
      );
      expect(stageStdout).toContain('0 symlinks');
      expect(stageStdout).toContain('cd apps/desktop && npx --yes electron-builder@26.0.12 --config electron-builder.yml');

      expect(existsSync(join(stageDir, 'package.json'))).toBe(true);
      expect(existsSync(join(stageDir, 'LICENSE'))).toBe(true);
      expect(existsSync(join(stageDir, 'dist', 'main.js'))).toBe(true);
      expect(existsSync(join(stageDir, 'dist', 'runtime.js'))).toBe(true);
      expect(existsSync(join(stageDir, 'dist', 'updates.js'))).toBe(true);
      expect(existsSync(join(stageDir, 'dist', 'preload.cjs'))).toBe(true);
      expect(existsSync(join(stageDir, 'web', 'index.html'))).toBe(true);
      expect(existsSync(join(stageDir, 'web', 'THIRD-PARTY-LICENSES.txt'))).toBe(true);
      expect(existsSync(join(stageDir, 'skills', 'pharos-reporter', 'SKILL.md'))).toBe(true);
      expect(
        existsSync(join(stageDir, 'skills', 'pharos-reporter', 'references', 'WRITING-CRAFT.md')),
      ).toBe(true);
      expect(readFileSync(join(stageDir, 'web', 'THIRD-PARTY-LICENSES.txt'), 'utf8')).toContain(
        'react@',
      );
      expect(
        existsSync(join(stageDir, 'node_modules', '@pharos', 'server', 'dist', 'index.js')),
      ).toBe(true);
      expect(
        existsSync(join(stageDir, 'node_modules', '@pharos', 'schema', 'dist', 'index.js')),
      ).toBe(true);
      expect(
        existsSync(join(stageDir, 'node_modules', 'electron-updater', 'package.json')),
      ).toBe(true);

      const stagedPkg = JSON.parse(readFileSync(join(stageDir, 'package.json'), 'utf8')) as {
        main: string;
        license: string;
        engines: { electron: string; node: string };
        dependencies: Record<string, string>;
      };
      expect(stagedPkg.main).toBe('dist/main.js');
      expect(stagedPkg.license).toBe('Apache-2.0');
      expect(stagedPkg.engines.electron).toContain('35');
      expect(stagedPkg.engines.node).toContain('22.13');
      expect(stagedPkg.dependencies['@pharos/server']).toBeTruthy();
      expect(stagedPkg.dependencies['@pharos/schema']).toBeTruthy();
      expect(stagedPkg.dependencies['@modelcontextprotocol/sdk']).toBeTruthy();
      expect(stagedPkg.dependencies['electron-updater']).toBeTruthy();
      expect(stagedPkg.dependencies['zod']).toBeTruthy();
      for (const [dep, ver] of Object.entries(stagedPkg.dependencies)) {
        expect(ver, `Staged dep ${dep} must not use workspace:*`).not.toMatch(/^workspace:/);
      }

      // Verify staged @pharos/server/package.json also has concrete versions (no workspace:*)
      const stagedServerPkg = JSON.parse(
        readFileSync(join(stageDir, 'node_modules', '@pharos', 'server', 'package.json'), 'utf8'),
      ) as { dependencies?: Record<string, string>; devDependencies?: unknown };
      expect(stagedServerPkg.dependencies?.['@pharos/schema']).not.toMatch(/^workspace:/);
      expect(stagedServerPkg.devDependencies).toBeUndefined();

      assertNoSymlinks(stageDir);

      // Smoke-test importing the staged runtime.js, updates.js, and bundled skills outside workspace node_modules
      const isolatedHome = join(workDir, 'isolated-home');
      const stagedRuntimeUrl = pathToFileURL(join(stageDir, 'dist', 'runtime.js')).href;
      const stagedUpdatesUrl = pathToFileURL(join(stageDir, 'dist', 'updates.js')).href;
      const stagedSetupUrl = pathToFileURL(
        join(stageDir, 'node_modules', '@pharos', 'server', 'dist', 'setup.js'),
      ).href;
      const smokeOut = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { realpathSync } from 'node:fs';
           import { join } from 'node:path';
           import { resolveOrStartDesktopServer, checkDesktopHealth, inspectDesktopLocalAgents } from ${JSON.stringify(stagedRuntimeUrl)};
           import { compareSemver, isApprovedReleaseUrl } from ${JSON.stringify(stagedUpdatesUrl)};
           import { resolveBundledSkillDir } from ${JSON.stringify(stagedSetupUrl)};
           const skillDir = resolveBundledSkillDir();
           const expectedSkillDir = realpathSync(join(${JSON.stringify(stageDir)}, 'skills', 'pharos-reporter'));
           const session = await resolveOrStartDesktopServer({
             preferredPort: 0,
             homeDir: ${JSON.stringify(isolatedHome)},
             seed: false,
             logger: { log: () => {}, warn: () => {} },
           });
           try {
             const health = await checkDesktopHealth(session);
             const agents = await inspectDesktopLocalAgents(session);
             const html = await (await fetch(session.url)).text();
             console.log(JSON.stringify({
               ok: health.healthy,
               tools: health.toolCount,
               hasRoot: html.includes('<div id="root">'),
               localAgentsAvailable: agents.available,
               skillResolvedInStage: realpathSync(skillDir) === expectedSkillDir,
               semverOk: compareSemver('0.4.0', '0.3.0') === 1 && isApprovedReleaseUrl('https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0'),
             }));
           } finally {
             await session.close();
           }`,
        ],
        {
          cwd: workDir,
          encoding: 'utf8',
        },
      );
      expect(JSON.parse(smokeOut.trim())).toEqual({
        ok: true,
        tools: 8,
        hasRoot: true,
        localAgentsAvailable: true,
        skillResolvedInStage: true,
        semverOk: true,
      });
    },
    30_000,
  );
});
