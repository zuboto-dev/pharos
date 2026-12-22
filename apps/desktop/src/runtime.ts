import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPharosServer, type StartedPharosServer } from '@pharos/server/local';
import { ensurePharosDirs, resolvePharosPaths } from '@pharos/server/paths';

export const DEFAULT_PHAROS_PORT = 4310;
export const LOOPBACK_HOST = '127.0.0.1';
/** Oldest MCP surface this app can attach to. Tools are only added, so newer servers stay compatible. */
export const MIN_MCP_TOOL_COUNT = 7;
export const EXPECTED_MCP_ENDPOINT = '/mcp';
export const MIN_NODE_VERSION = '22.13.0';
export const MIN_ELECTRON_MAJOR = 35;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3000;

export const DEFAULT_WINDOW_BOUNDS = {
  width: 1360,
  height: 880,
  minWidth: 960,
  minHeight: 640,
} as const;

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:']);
const SQLITE_MAGIC_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const MIN_VISIBLE_OVERLAP_WIDTH = 100;
const MIN_VISIBLE_OVERLAP_HEIGHT = 50;

export interface PharosDesktopBridgeInfo {
  readonly isDesktop: true;
  readonly platform: string;
  readonly versions: {
    readonly electron: string | null;
    readonly node: string | null;
    readonly chrome: string | null;
  };
}

export interface DisplayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
}

export interface HardenedWindowOptions {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  x?: number;
  y?: number;
  title: string;
  backgroundColor: string;
  show: boolean;
  webPreferences: {
    contextIsolation: true;
    nodeIntegration: false;
    sandbox: true;
    webSecurity: true;
    allowRunningInsecureContent: false;
    preload: string;
  };
}

export interface PharosHealthPayload {
  ok: true;
  version: string;
  mcpEndpoint: string;
  toolCount: number;
  authRequired?: boolean;
  authScope?: string;
  envLabel?: string;
  commitSha?: string;
  homeDir?: string;
  dbPath?: string;
  filesDir?: string;
  backupsDir?: string;
  backupCount?: number;
  latestBackupAt?: string | null;
  sseClients?: number;
}

export type HealthProbeResult =
  | { reachable: false; compatible: false; reason: string }
  | { reachable: true; compatible: false; reason: string; status?: number }
  | { reachable: true; compatible: true; health: PharosHealthPayload };

export interface DesktopBootstrapOptions {
  preferredPort?: number;
  host?: string;
  homeDir?: string;
  staticDir?: string;
  seed?: boolean;
  attachExisting?: boolean;
  probeTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'log' | 'warn'>;
}

export interface DesktopSession {
  readonly mode: 'attached' | 'embedded';
  readonly ownsServer: boolean;
  readonly url: string;
  readonly origin: string;
  readonly mcpUrl: string;
  readonly port: number;
  readonly host: string;
  readonly homeDir: string;
  readonly version: string;
  readonly ownedServer?: StartedPharosServer;
  readonly close: () => Promise<void>;
}

export interface DesktopBackupResult {
  readonly backupFile: string;
  readonly totalBackups: number;
  readonly backupsDir: string;
}

export interface DesktopHealthReport {
  readonly healthy: boolean;
  readonly mode: 'attached' | 'embedded';
  readonly url: string;
  readonly mcpUrl: string;
  readonly homeDir: string;
  readonly version: string;
  readonly toolCount: number | null;
  readonly backupCount?: number;
  readonly sseClients?: number;
  readonly detail: string;
}

export interface DesktopLocalAgentHookHealth {
  readonly status: string;
  readonly detail: string;
}

export interface DesktopLocalAgentStatus {
  readonly available: boolean;
  readonly detected: readonly string[];
  readonly configured: readonly string[];
  readonly unconfigured: readonly string[];
  readonly hooks: Readonly<Record<string, DesktopLocalAgentHookHealth>>;
}

export interface DesktopLocalAgentConnectResult extends DesktopLocalAgentStatus {
  readonly ok: boolean;
  readonly connected: readonly string[];
}

export type DesktopMenuActionId =
  | 'setup-agents'
  | 'copy-mcp-url'
  | 'create-backup'
  | 'open-data-folder'
  | 'open-in-browser'
  | 'check-health'
  | 'check-updates'
  | 'toggle-auto-updates'
  | 'reload';

export interface DesktopMenuItemSpec {
  readonly id?: string;
  readonly label?: string;
  readonly type?: 'normal' | 'separator' | 'checkbox';
  readonly checked?: boolean;
  readonly role?:
    | 'undo'
    | 'redo'
    | 'cut'
    | 'copy'
    | 'paste'
    | 'selectAll'
    | 'forceReload'
    | 'toggleDevTools'
    | 'resetZoom'
    | 'zoomIn'
    | 'zoomOut'
    | 'togglefullscreen'
    | 'minimize'
    | 'zoom'
    | 'close'
    | 'about'
    | 'services'
    | 'hide'
    | 'hideOthers'
    | 'unhide'
    | 'quit';
  readonly accelerator?: string;
  readonly action?: DesktopMenuActionId;
}

export interface DesktopMenuSectionSpec {
  readonly id: string;
  readonly label: string;
  readonly items: readonly DesktopMenuItemSpec[];
}

export interface GuardableEvent {
  preventDefault(): void;
  readonly url?: string;
  readonly isMainFrame?: boolean;
}

export interface GuardableWebContents {
  readonly session: {
    setPermissionRequestHandler(
      handler:
        | ((
            webContents: unknown,
            permission: string,
            callback: (permissionGranted: boolean) => void,
            details: { requestingUrl?: string },
          ) => void)
        | null,
    ): void;
    setPermissionCheckHandler(
      handler:
        | ((
            webContents: unknown,
            permission: string,
            requestingOrigin: string,
            details?: { requestingUrl?: string; securityOrigin?: string },
          ) => boolean)
        | null,
    ): void;
  };
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
  on(
    event: 'will-attach-webview',
    listener: (event: GuardableEvent) => void,
  ): unknown;
  on(
    event: 'will-navigate',
    listener: (event: GuardableEvent, urlOrDetails?: string | { url?: string }) => void,
  ): unknown;
  on(
    event: 'will-redirect',
    listener: (
      event: GuardableEvent,
      urlOrDetails?: string | { url?: string; isMainFrame?: boolean },
      isInPlace?: boolean,
      isMainFrame?: boolean,
    ) => void,
  ): unknown;
}

// ── Runtime version checks (Node 22.13+ / Electron 35+ for built-in node:sqlite) ─

export function parseSemverTuple(raw: string): readonly [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(cleaned);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isSupportedNodeVersion(nodeVersion: string): boolean {
  const tuple = parseSemverTuple(nodeVersion);
  if (!tuple) return false;
  const [major, minor] = tuple;
  return (major === 22 && minor >= 13) || major >= 23;
}

export function isSupportedElectronVersion(electronVersion: string): boolean {
  const tuple = parseSemverTuple(electronVersion);
  if (!tuple) return false;
  return tuple[0] >= MIN_ELECTRON_MAJOR;
}

export function assertSupportedDesktopRuntime(
  versions: { node?: string; electron?: string } = process.versions,
): void {
  const nodeVersion = versions.node ?? '';
  if (!isSupportedNodeVersion(nodeVersion)) {
    throw new Error(
      `Pharos Desktop requires Node.js >= ${MIN_NODE_VERSION} (built-in node:sqlite); detected "${nodeVersion || 'unknown'}".`,
    );
  }
  if (versions.electron !== undefined && !isSupportedElectronVersion(versions.electron)) {
    throw new Error(
      `Pharos Desktop requires Electron >= ${MIN_ELECTRON_MAJOR}.0.0 (bundles Node 22.14+ with node:sqlite); detected "${versions.electron}".`,
    );
  }
}

// ── Strict URL, navigation, permission, and webContents security guards ──────

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseUrlStrict(raw: string): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

/**
 * Allows navigation inside the privileged BrowserWindow ONLY when targetUrl shares
 * the exact protocol + host + port origin of the local Pharos server and carries no credentials.
 */
export function isAllowedAppNavigation(targetUrl: string, appOrigin: string): boolean {
  const target = parseUrlStrict(targetUrl);
  const app = parseUrlStrict(appOrigin);
  if (!target || !app) return false;
  if (!SAFE_EXTERNAL_PROTOCOLS.has(app.protocol)) return false;
  if (!SAFE_EXTERNAL_PROTOCOLS.has(target.protocol)) return false;
  if (target.username !== '' || target.password !== '') return false;
  return target.origin === app.origin && target.protocol === app.protocol;
}

/**
 * Strictly allows only credential-free `http:` and `https:` URLs to be handed off
 * to the host OS via `shell.openExternal`. Blocks `file:`, `javascript:`, `data:`,
 * `smb:`, `ftp:`, custom application schemes, and control characters.
 */
export function isSafeExternalUrl(targetUrl: string): boolean {
  const parsed = parseUrlStrict(targetUrl);
  if (!parsed) return false;
  if (!SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return false;
  if (!parsed.hostname) return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return true;
}

/**
 * Extracts target URL across Electron navigation event callback signatures
 * (`(event, url)` vs `(event, { url })` vs `(eventWithUrl)`).
 */
export function extractNavigationUrl(
  event: { url?: unknown } | undefined,
  urlOrDetails?: string | { url?: unknown },
): string {
  if (typeof urlOrDetails === 'string') return urlOrDetails;
  if (urlOrDetails && typeof urlOrDetails === 'object' && typeof urlOrDetails.url === 'string') {
    return urlOrDetails.url;
  }
  if (event && typeof event.url === 'string') return event.url;
  return '';
}

/**
 * Policy for `webContents.setWindowOpenHandler`: always denies unmanaged pop-up
 * BrowserWindows and optionally opens safe `http(s):` URLs in the default browser.
 */
export function decideWindowOpenAction(
  targetUrl: string,
  _appOrigin: string,
): { action: 'deny'; openExternalUrl?: string } {
  if (isSafeExternalUrl(targetUrl)) {
    return { action: 'deny', openExternalUrl: targetUrl.trim() };
  }
  return { action: 'deny' };
}

/**
 * Denies all browser permission prompts except clipboard writes originating from
 * the local Pharos app origin (used by "Copy reference" and copy-link actions).
 */
export function isAllowedPermissionRequest(
  permission: string,
  requestingUrl: string | undefined,
  appOrigin: string,
): boolean {
  if (permission !== 'clipboard-sanitized-write') return false;
  if (!requestingUrl) return false;
  return isAllowedAppNavigation(requestingUrl, appOrigin);
}

/**
 * Attaches all Electron WebContents security listeners (webview block, pop-up denial,
 * navigation & redirect origin locks, and permission allowlist).
 */
export function wireWebContentsSecurityGuards(
  contents: GuardableWebContents,
  deps: {
    getAppOrigin: () => string;
    openExternal: (url: string) => void;
  },
): void {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  contents.setWindowOpenHandler((details) => {
    const decision = decideWindowOpenAction(details.url, deps.getAppOrigin());
    if (decision.openExternalUrl) {
      deps.openExternal(decision.openExternalUrl);
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, urlOrDetails) => {
    const targetUrl = extractNavigationUrl(event, urlOrDetails);
    const origin = deps.getAppOrigin();
    if (origin && isAllowedAppNavigation(targetUrl, origin)) {
      return;
    }
    event.preventDefault();
    if (isSafeExternalUrl(targetUrl)) {
      deps.openExternal(targetUrl);
    }
  });

  contents.on('will-redirect', (event, urlOrDetails, _isInPlace, isMainFrameArg) => {
    const targetUrl = extractNavigationUrl(event, urlOrDetails);
    const origin = deps.getAppOrigin();
    if (origin && isAllowedAppNavigation(targetUrl, origin)) {
      return;
    }
    const isMainFrame =
      typeof isMainFrameArg === 'boolean'
        ? isMainFrameArg
        : typeof event.isMainFrame === 'boolean'
          ? event.isMainFrame
          : typeof urlOrDetails === 'object' && typeof urlOrDetails?.isMainFrame === 'boolean'
            ? urlOrDetails.isMainFrame
            : true;
    event.preventDefault();
    if (isMainFrame && isSafeExternalUrl(targetUrl)) {
      deps.openExternal(targetUrl);
    }
  });

  contents.session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const origin = deps.getAppOrigin();
    const allowed = origin
      ? isAllowedPermissionRequest(permission, details.requestingUrl, origin)
      : false;
    callback(allowed);
  });

  contents.session.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    const origin = deps.getAppOrigin();
    return origin ? isAllowedPermissionRequest(permission, requestingOrigin, origin) : false;
  });
}

/**
 * Coordinates Electron's `before-quit` event so async shutdown runs exactly once,
 * duplicate quit signals during in-flight shutdown remain prevented until shutdown settles,
 * and final `quit()` exits cleanly once completed.
 */
export function createBeforeQuitHandler(
  shutdownFn: () => Promise<void>,
  quitFn: () => void,
  onInstallQuitFn?: () => void,
  isInstallingUpdate?: () => boolean,
): (event: Pick<GuardableEvent, 'preventDefault'>) => void {
  let completed = false;
  let inFlight: Promise<void> | null = null;

  return (event) => {
    if (completed) return;
    event.preventDefault();
    if (!inFlight) {
      inFlight = shutdownFn().finally(() => {
        completed = true;
        if (isInstallingUpdate?.() && onInstallQuitFn) {
          onInstallQuitFn();
        } else {
          quitFn();
        }
      });
    }
  };
}

// ── Path resolution & loopback normalization ─────────────────────────────────

export function normalizeDesktopHost(rawHost?: string): string {
  const trimmed = (rawHost ?? LOOPBACK_HOST).trim();
  const host = trimmed || LOOPBACK_HOST;
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `Pharos Desktop only binds to loopback addresses (127.0.0.1, localhost, ::1); refused host "${host}".`,
    );
  }
  return host;
}

export function formatLoopbackOrigin(host: string, port: number): string {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `http://${formattedHost}:${port}`;
}

export function parsePreferredPort(rawPort?: number | string): number {
  const candidate = rawPort ?? process.env['PHAROS_PORT'] ?? DEFAULT_PHAROS_PORT;
  const parsed =
    typeof candidate === 'number'
      ? candidate
      : /^\d+$/.test(String(candidate).trim())
        ? Number(String(candidate).trim())
        : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(
      `Invalid desktop port "${String(candidate)}": expected an integer between 0 and 65535.`,
    );
  }
  return parsed;
}

export function resolveDesktopStaticDir(options?: {
  staticDir?: string;
  resourcesPath?: string;
  moduleDir?: string;
}): string {
  const explicit = options?.staticDir?.trim() || process.env['PHAROS_STATIC_DIR']?.trim();
  if (explicit) {
    return resolve(explicit);
  }

  const moduleDir = options?.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const candidates: string[] = [];

  // 1. Staged/asar desktop bundle layout (<app>/dist/runtime.js -> <app>/web)
  candidates.push(resolve(moduleDir, '../web'));

  // 2. Electron packaged extraResources layout (<resources>/web)
  const resourcesPath =
    options?.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(resolve(resourcesPath, 'web'));
    candidates.push(resolve(resourcesPath, 'app', 'web'));
  }

  // 3. Monorepo development layout (apps/desktop/dist -> apps/web/dist)
  candidates.push(resolve(moduleDir, '../../web/dist'));

  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html'))) {
      return dir;
    }
  }

  return resolve(moduleDir, '../../web/dist');
}

export function resolveDesktopPreloadPath(moduleDir?: string): string {
  const baseDir = moduleDir ?? dirname(fileURLToPath(import.meta.url));
  return resolve(baseDir, 'preload.cjs');
}

function canonicalizeDirForCompare(dir: string): string {
  const abs = resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

// ── Health probing & loopback server attach/start lifecycle ──────────────────

function isValidHealthPayload(body: unknown): body is PharosHealthPayload {
  if (!body || typeof body !== 'object') return false;
  const obj = body as Record<string, unknown>;
  return (
    obj['ok'] === true &&
    typeof obj['toolCount'] === 'number' &&
    obj['toolCount'] >= MIN_MCP_TOOL_COUNT &&
    obj['mcpEndpoint'] === EXPECTED_MCP_ENDPOINT &&
    typeof obj['version'] === 'string' &&
    obj['version'].trim().length > 0
  );
}

export async function probeLocalPharosHealth(
  baseUrl: string,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<HealthProbeResult> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 1500;
  const healthUrl = `${baseUrl.replace(/\/+$/, '')}/api/health`;

  let res: Response;
  try {
    res = await fetchFn(healthUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      reachable: false,
      compatible: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  if (!res.ok) {
    return {
      reachable: true,
      compatible: false,
      status: res.status,
      reason: `Unexpected HTTP ${res.status} from ${healthUrl}`,
    };
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return {
      reachable: true,
      compatible: false,
      status: res.status,
      reason: `Non-JSON response from ${healthUrl}`,
    };
  }

  if (!isValidHealthPayload(json)) {
    return {
      reachable: true,
      compatible: false,
      status: res.status,
      reason: `Service at ${baseUrl} is not a compatible Pharos server`,
    };
  }

  return {
    reachable: true,
    compatible: true,
    health: json,
  };
}

function canAttachToHealthyServer(
  health: PharosHealthPayload,
  explicitHomeDir: string | undefined,
): { attachable: true } | { attachable: false; reason: string } {
  if (health.authRequired === true) {
    return {
      attachable: false,
      reason: 'running local Pharos server requires authentication',
    };
  }
  if (explicitHomeDir && health.homeDir) {
    const requested = canonicalizeDirForCompare(explicitHomeDir);
    const active = canonicalizeDirForCompare(health.homeDir);
    if (requested !== active) {
      return {
        attachable: false,
        reason: `running local Pharos server uses a different workspace (${health.homeDir})`,
      };
    }
  }
  return { attachable: true };
}

function isAddressInUseError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'EADDRINUSE';
}

function buildAttachedSession(
  host: string,
  port: number,
  health: PharosHealthPayload,
  fallbackHomeDir: string,
): DesktopSession {
  const origin = formatLoopbackOrigin(host, port);
  const homeDir = health.homeDir ? resolve(health.homeDir) : fallbackHomeDir;
  return {
    mode: 'attached',
    ownsServer: false,
    url: origin,
    origin,
    mcpUrl: `${origin}${EXPECTED_MCP_ENDPOINT}`,
    port,
    host,
    homeDir,
    version: health.version,
    // Read-only ownership: closing the desktop app must NEVER shut down an external server.
    close: async () => {},
  };
}

function buildEmbeddedSession(
  started: StartedPharosServer,
  shutdownTimeoutMs: number,
): DesktopSession {
  const origin = formatLoopbackOrigin(started.info.host, started.info.port);
  let closePromise: Promise<void> | null = null;
  const boundedTimeoutMs = Math.max(50, Math.round(shutdownTimeoutMs));

  const closeBounded = async (): Promise<void> => {
    // Drop idle keep-alive sockets immediately so graceful drain finishes quickly.
    started.handle.server.closeIdleConnections?.();

    const shutdown = started.close();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = await Promise.race([
      shutdown.then(
        () => false,
        () => false,
      ),
      new Promise<boolean>((resolveTimer) => {
        timer = setTimeout(() => resolveTimer(true), boundedTimeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer) {
      clearTimeout(timer);
    }

    if (timedOut) {
      // Force-close lingering HTTP/MCP streams so Electron quit never hangs indefinitely.
      started.handle.server.closeAllConnections?.();
      await Promise.race([
        shutdown.catch(() => {}),
        new Promise<void>((resolveGrace) => {
          const grace = setTimeout(resolveGrace, 250);
          grace.unref?.();
        }),
      ]);
      try {
        started.store.close();
      } catch {
        // Store already closed by started.close()
      }
    }
  };

  return {
    mode: 'embedded',
    ownsServer: true,
    url: origin,
    origin,
    mcpUrl: `${origin}${EXPECTED_MCP_ENDPOINT}`,
    port: started.info.port,
    host: started.info.host,
    homeDir: started.store.paths.homeDir,
    version: readDesktopPackageVersion(),
    ownedServer: started,
    close: () => {
      if (!closePromise) {
        closePromise = closeBounded();
      }
      return closePromise;
    },
  };
}

export function readDesktopPackageVersion(): string {
  try {
    const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '../package.json');
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // Fallback when packaged without adjacent package.json
  }
  return '0.4.0';
}

/**
 * Resolves the local Pharos backend for the Electron desktop app:
 * 1. Probes http://127.0.0.1:<preferredPort>/api/health first and attaches read-only
 *    if a compatible unauthenticated local Pharos server is already running.
 * 2. Otherwise starts an embedded loopback Pharos server serving the built web UI.
 * 3. On EADDRINUSE (port conflict with another process or workspace), re-probes once
 *    for TOCTOU safety and falls back automatically to an OS-assigned loopback port (0).
 */
export async function resolveOrStartDesktopServer(
  options: DesktopBootstrapOptions = {},
): Promise<DesktopSession> {
  const logger = options.logger ?? console;
  const host = normalizeDesktopHost(options.host);
  const preferredPort = parsePreferredPort(options.preferredPort);
  const explicitHomeDir = options.homeDir?.trim() || process.env['PHAROS_HOME']?.trim() || undefined;
  const resolvedPaths = resolvePharosPaths(explicitHomeDir);
  const staticDir = resolveDesktopStaticDir({
    ...(options.staticDir !== undefined ? { staticDir: options.staticDir } : {}),
  });
  const attachExisting =
    options.attachExisting ?? process.env['PHAROS_DESKTOP_FORCE_EMBEDDED'] !== '1';
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const probeOptions = {
    ...(options.probeTimeoutMs !== undefined ? { timeoutMs: options.probeTimeoutMs } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  };

  if (attachExisting && preferredPort > 0) {
    const candidateOrigin = formatLoopbackOrigin(host, preferredPort);
    const probe = await probeLocalPharosHealth(candidateOrigin, probeOptions);
    if (probe.compatible) {
      const check = canAttachToHealthyServer(probe.health, explicitHomeDir);
      if (check.attachable) {
        logger.log(`[pharos-desktop] attached to existing local Pharos server at ${candidateOrigin}`);
        return buildAttachedSession(host, preferredPort, probe.health, resolvedPaths.homeDir);
      }
      logger.warn(
        `[pharos-desktop] skipping attach on ${candidateOrigin} (${check.reason}); starting embedded server on an available loopback port.`,
      );
      const started = await startPharosServer({
        host,
        port: 0,
        ...(explicitHomeDir !== undefined ? { homeDir: explicitHomeDir } : {}),
        ...(options.seed !== undefined ? { seed: options.seed } : {}),
        staticDir,
        registerSignalHandlers: false,
        logger,
      });
      return buildEmbeddedSession(started, shutdownTimeoutMs);
    }
  }

  try {
    const started = await startPharosServer({
      host,
      port: preferredPort,
      ...(explicitHomeDir !== undefined ? { homeDir: explicitHomeDir } : {}),
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
      staticDir,
      registerSignalHandlers: false,
      logger,
    });
    return buildEmbeddedSession(started, shutdownTimeoutMs);
  } catch (err) {
    if (!isAddressInUseError(err) || preferredPort === 0) {
      throw err;
    }

    // Re-probe once in case another Pharos instance finished binding during startup
    if (attachExisting) {
      const candidateOrigin = formatLoopbackOrigin(host, preferredPort);
      const retryProbe = await probeLocalPharosHealth(candidateOrigin, probeOptions);
      if (retryProbe.compatible) {
        const check = canAttachToHealthyServer(retryProbe.health, explicitHomeDir);
        if (check.attachable) {
          logger.log(
            `[pharos-desktop] attached to local Pharos server that became ready at ${candidateOrigin}`,
          );
          return buildAttachedSession(host, preferredPort, retryProbe.health, resolvedPaths.homeDir);
        }
      }
    }

    logger.warn(
      `[pharos-desktop] port ${preferredPort} on ${host} is already in use; falling back to an available loopback port.`,
    );
    const started = await startPharosServer({
      host,
      port: 0,
      ...(explicitHomeDir !== undefined ? { homeDir: explicitHomeDir } : {}),
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
      staticDir,
      registerSignalHandlers: false,
      logger,
    });
    return buildEmbeddedSession(started, shutdownTimeoutMs);
  }
}

// ── Desktop quick actions: backups & health checks ───────────────────────────

function formatBackupTimestamp(at = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    at.getFullYear(),
    pad(at.getMonth() + 1),
    pad(at.getDate()),
    '-',
    pad(at.getHours()),
    pad(at.getMinutes()),
    pad(at.getSeconds()),
  ].join('');
}

function listAndPruneBackups(backupsDir: string, keepCount: number): string[] {
  if (!existsSync(backupsDir)) return [];
  const files = readdirSync(backupsDir)
    .filter((f) => f.startsWith('pharos-') && f.endsWith('.db'))
    .map((f) => join(backupsDir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs || b.localeCompare(a));

  if (keepCount > 0 && files.length > keepCount) {
    for (const stale of files.slice(keepCount)) {
      try {
        rmSync(stale, { force: true });
      } catch {
        // Non-fatal pruning failure
      }
    }
    return files.slice(0, keepCount);
  }
  return files;
}

/**
 * Creates a WAL-consistent SQLite backup snapshot:
 * - Embedded mode: invokes `store.backupDatabase(keepCount)` directly on the owned store.
 * - Attached mode: requests `GET /api/backup` from the running server so the owning server
 *   creates the `VACUUM INTO` snapshot without opening a second database writer/migrator.
 */
export async function createDesktopBackup(
  session: DesktopSession,
  options?: { keepCount?: number; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<DesktopBackupResult> {
  const keepCount = options?.keepCount ?? 7;

  if (session.mode === 'embedded' && session.ownedServer) {
    const backupFile = session.ownedServer.store.backupDatabase(keepCount);
    const totalBackups = session.ownedServer.store.listBackups().length;
    return {
      backupFile,
      totalBackups,
      backupsDir: session.ownedServer.store.paths.backupsDir,
    };
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const backupUrl = `${session.url.replace(/\/+$/, '')}/api/backup`;
  const res = await fetchFn(backupUrl, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Running Pharos server refused backup request (HTTP ${res.status}).`);
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < SQLITE_MAGIC_HEADER.length || !bytes.subarray(0, 16).equals(SQLITE_MAGIC_HEADER)) {
    throw new Error('Backup response from local Pharos server was not a valid SQLite database.');
  }

  const paths = resolvePharosPaths(session.homeDir);
  ensurePharosDirs(paths);

  const stamp = formatBackupTimestamp();
  let targetFile = join(paths.backupsDir, `pharos-${stamp}.db`);
  if (existsSync(targetFile)) {
    targetFile = join(paths.backupsDir, `pharos-${stamp}-${Date.now()}.db`);
  }
  const tmpFile = `${targetFile}.tmp`;
  try {
    writeFileSync(tmpFile, bytes, { mode: 0o600 });
    renameSync(tmpFile, targetFile);
  } catch (err) {
    rmSync(tmpFile, { force: true });
    throw err;
  }

  const remaining = listAndPruneBackups(paths.backupsDir, keepCount);
  return {
    backupFile: targetFile,
    totalBackups: remaining.length,
    backupsDir: paths.backupsDir,
  };
}

export async function checkDesktopHealth(
  session: DesktopSession,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<DesktopHealthReport> {
  const probe = await probeLocalPharosHealth(session.url, options);
  if (!probe.compatible) {
    return {
      healthy: false,
      mode: session.mode,
      url: session.url,
      mcpUrl: session.mcpUrl,
      homeDir: session.homeDir,
      version: session.version,
      toolCount: null,
      detail: probe.reason,
    };
  }

  const h = probe.health;
  return {
    healthy: true,
    mode: session.mode,
    url: session.url,
    mcpUrl: session.mcpUrl,
    homeDir: h.homeDir ?? session.homeDir,
    version: h.version,
    toolCount: h.toolCount,
    ...(h.backupCount !== undefined ? { backupCount: h.backupCount } : {}),
    ...(h.sseClients !== undefined ? { sseClients: h.sseClients } : {}),
    detail: `Connected (${session.mode === 'attached' ? 'attached to existing local server' : 'embedded local server'})`,
  };
}

// ── In-app local AI agent detection & 1-click setup ──────────────────────────

const AGENT_DISPLAY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
});

export function formatDesktopAgentName(client: string): string {
  const key = client.trim().toLowerCase();
  return AGENT_DISPLAY_NAMES[key] ?? client.trim();
}

function parseStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function parseHooksRecord(raw: unknown): Record<string, DesktopLocalAgentHookHealth> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, DesktopLocalAgentHookHealth> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as { status?: unknown; detail?: unknown };
    if (typeof rec.status === 'string' && typeof rec.detail === 'string') {
      out[k] = { status: rec.status, detail: rec.detail };
    }
  }
  return out;
}

function normalizeLocalAgentStatus(raw: unknown): DesktopLocalAgentStatus {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Local Pharos server returned an unexpected agent setup response.');
  }
  const obj = raw as {
    available?: unknown;
    detected?: unknown;
    configured?: unknown;
    hooks?: unknown;
  };
  const available = obj.available === true;
  const detected = parseStringList(obj.detected);
  const configured = parseStringList(obj.configured);
  const configuredSet = new Set(configured);
  const unconfigured = detected.filter((c) => !configuredSet.has(c));
  return {
    available,
    detected,
    configured,
    unconfigured,
    hooks: parseHooksRecord(obj.hooks),
  };
}

/**
 * Inspects local AI coding clients (Antigravity, Claude Code, Codex, Cursor) via
 * the active loopback Pharos server (`GET /api/local-agents`).
 */
export async function inspectDesktopLocalAgents(
  session: DesktopSession,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<DesktopLocalAgentStatus> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 5000;
  const endpoint = `${session.url.replace(/\/+$/, '')}/api/local-agents`;
  const res = await fetchFn(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Could not inspect local AI agents (HTTP ${res.status}).`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new Error('Local Pharos server returned non-JSON for /api/local-agents.');
  }
  return normalizeLocalAgentStatus(json);
}

/**
 * Wires detected local AI agents in 1 click without terminal commands via the active
 * loopback Pharos server (`POST /api/local-agents/connect`), reusing `runSetupCommand`
 * with bundled skills, rules, hooks, and the active loopback MCP endpoint.
 */
export async function connectDesktopLocalAgents(
  session: DesktopSession,
  agents?: readonly string[],
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<DesktopLocalAgentConnectResult> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const endpoint = `${session.url.replace(/\/+$/, '')}/api/local-agents/connect`;
  const payload = agents && agents.length > 0 ? { agents: [...agents] } : {};
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: session.origin,
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errMsg =
      json && typeof json === 'object' && typeof (json as { error?: unknown }).error === 'string'
        ? (json as { error: string }).error
        : `Local agent setup failed (HTTP ${res.status}).`;
    throw new Error(errMsg);
  }

  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('Local Pharos server returned an unexpected agent connect response.');
  }
  const obj = json as { ok?: unknown; connected?: unknown };
  if (obj.ok !== true || !Array.isArray(obj.connected)) {
    throw new Error('Local Pharos server did not confirm local agent setup success.');
  }

  const status = normalizeLocalAgentStatus(json);
  const connected = parseStringList(obj.connected);
  return {
    ...status,
    ok: true,
    connected,
  };
}

// ── Window state persistence, display clamping & hardened BrowserWindow options ─

function isFiniteInt(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

export function sanitizeWindowState(raw: unknown): WindowState {
  if (!raw || typeof raw !== 'object') {
    return {
      width: DEFAULT_WINDOW_BOUNDS.width,
      height: DEFAULT_WINDOW_BOUNDS.height,
      isMaximized: false,
    };
  }

  const obj = raw as Record<string, unknown>;
  const width = isFiniteInt(obj['width'])
    ? Math.max(DEFAULT_WINDOW_BOUNDS.minWidth, Math.min(8192, Math.round(obj['width'])))
    : DEFAULT_WINDOW_BOUNDS.width;
  const height = isFiniteInt(obj['height'])
    ? Math.max(DEFAULT_WINDOW_BOUNDS.minHeight, Math.min(4320, Math.round(obj['height'])))
    : DEFAULT_WINDOW_BOUNDS.height;
  const x =
    isFiniteInt(obj['x']) && obj['x'] >= -16384 && obj['x'] <= 16384
      ? Math.round(obj['x'])
      : undefined;
  const y =
    isFiniteInt(obj['y']) && obj['y'] >= -16384 && obj['y'] <= 16384
      ? Math.round(obj['y'])
      : undefined;
  const isMaximized = obj['isMaximized'] === true;

  return {
    width,
    height,
    ...(x !== undefined && y !== undefined ? { x, y } : {}),
    isMaximized,
  };
}

function overlapArea(a: DisplayRect, b: DisplayRect): { width: number; height: number } {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return { width, height };
}

/**
 * Ensures saved window bounds land visibly on at least one currently connected display.
 * When a previously used monitor has been unplugged, drops stale (x, y) coordinates so
 * the OS centers the window cleanly on the active display.
 */
export function clampWindowStateToDisplays(
  state: WindowState,
  workAreas: readonly DisplayRect[],
): WindowState {
  const clean = sanitizeWindowState(state);
  if (workAreas.length === 0) {
    return clean;
  }

  const primary = workAreas[0]!;
  if (clean.x === undefined || clean.y === undefined) {
    return {
      width: Math.min(clean.width, primary.width),
      height: Math.min(clean.height, primary.height),
      isMaximized: clean.isMaximized,
    };
  }

  const winRect: DisplayRect = {
    x: clean.x,
    y: clean.y,
    width: clean.width,
    height: clean.height,
  };

  let bestDisplay: DisplayRect | null = null;
  let bestScore = 0;
  for (const area of workAreas) {
    const overlap = overlapArea(winRect, area);
    if (
      overlap.width >= MIN_VISIBLE_OVERLAP_WIDTH &&
      overlap.height >= MIN_VISIBLE_OVERLAP_HEIGHT
    ) {
      const score = overlap.width * overlap.height;
      if (score > bestScore) {
        bestScore = score;
        bestDisplay = area;
      }
    }
  }

  if (!bestDisplay) {
    // Saved window is off-screen (e.g. disconnected external monitor) — reset position.
    return {
      width: Math.min(clean.width, primary.width),
      height: Math.min(clean.height, primary.height),
      isMaximized: clean.isMaximized,
    };
  }

  const width = Math.min(clean.width, bestDisplay.width);
  const height = Math.min(clean.height, bestDisplay.height);
  const clampedY = Math.max(
    bestDisplay.y,
    Math.min(clean.y, bestDisplay.y + bestDisplay.height - MIN_VISIBLE_OVERLAP_HEIGHT),
  );
  const clampedX = Math.max(
    bestDisplay.x - width + MIN_VISIBLE_OVERLAP_WIDTH,
    Math.min(clean.x, bestDisplay.x + bestDisplay.width - MIN_VISIBLE_OVERLAP_WIDTH),
  );

  return {
    width,
    height,
    x: Math.round(clampedX),
    y: Math.round(clampedY),
    isMaximized: clean.isMaximized,
  };
}

export function loadWindowState(filePath: string): WindowState {
  try {
    if (!existsSync(filePath)) {
      return sanitizeWindowState(null);
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return sanitizeWindowState(parsed);
  } catch {
    return sanitizeWindowState(null);
  }
}

export function saveWindowState(filePath: string, state: WindowState): void {
  const clean = sanitizeWindowState(state);
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal: window bounds persistence should never prevent clean app exit
  }
}

export function buildBrowserWindowOptions(
  preloadPath: string,
  state: WindowState,
): HardenedWindowOptions {
  const clean = sanitizeWindowState(state);
  return {
    width: clean.width,
    height: clean.height,
    minWidth: DEFAULT_WINDOW_BOUNDS.minWidth,
    minHeight: DEFAULT_WINDOW_BOUNDS.minHeight,
    ...(clean.x !== undefined && clean.y !== undefined ? { x: clean.x, y: clean.y } : {}),
    title: 'Pharos',
    backgroundColor: '#f8f8f6',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: preloadPath,
    },
  };
}

// ── Native application menu specification ────────────────────────────────────

export function buildDesktopMenuSpec(options: {
  platform: string;
  mcpUrl: string;
  appUrl: string;
  homeDir: string;
  checkUpdatesOnStartup?: boolean;
}): DesktopMenuSectionSpec[] {
  const isMac = options.platform === 'darwin';
  const autoUpdatesEnabled = options.checkUpdatesOnStartup === true;
  const sections: DesktopMenuSectionSpec[] = [];

  if (isMac) {
    sections.push({
      id: 'app',
      label: 'Pharos',
      items: [
        { role: 'about' },
        { type: 'separator' },
        {
          id: 'check-updates',
          label: 'Check for Updates…',
          action: 'check-updates',
        },
        {
          id: 'toggle-auto-updates',
          label: 'Check for Updates Automatically',
          type: 'checkbox',
          checked: autoUpdatesEnabled,
          action: 'toggle-auto-updates',
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }

  const workspaceItems: DesktopMenuItemSpec[] = [
    {
      id: 'setup-agents',
      label: 'Set Up Local AI Agents…',
      accelerator: 'CmdOrCtrl+Shift+A',
      action: 'setup-agents',
    },
    {
      id: 'copy-mcp-url',
      label: `Copy MCP Endpoint (${options.mcpUrl})`,
      accelerator: 'CmdOrCtrl+Shift+M',
      action: 'copy-mcp-url',
    },
    {
      id: 'create-backup',
      label: 'Create Backup Now',
      accelerator: 'CmdOrCtrl+Shift+B',
      action: 'create-backup',
    },
    {
      id: 'open-data-folder',
      label: 'Open Pharos Data Folder',
      action: 'open-data-folder',
    },
    {
      id: 'open-in-browser',
      label: 'Open in Browser',
      action: 'open-in-browser',
    },
    { type: 'separator' },
    {
      id: 'check-health',
      label: 'Check Health',
      action: 'check-health',
    },
    ...(!isMac
      ? ([
          {
            id: 'check-updates',
            label: 'Check for Updates…',
            action: 'check-updates',
          },
          {
            id: 'toggle-auto-updates',
            label: 'Check for Updates Automatically',
            type: 'checkbox',
            checked: autoUpdatesEnabled,
            action: 'toggle-auto-updates',
          },
        ] as DesktopMenuItemSpec[])
      : []),
    {
      id: 'reload',
      label: 'Reload',
      accelerator: 'CmdOrCtrl+R',
      action: 'reload',
    },
  ];

  if (!isMac) {
    workspaceItems.push({ type: 'separator' }, { role: 'quit' });
  }

  sections.push({
    id: 'workspace',
    label: isMac ? 'Workspace' : 'Pharos',
    items: workspaceItems,
  });

  sections.push({
    id: 'edit',
    label: 'Edit',
    items: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  });

  // View omits role: 'reload' because Workspace already owns the single CmdOrCtrl+R shortcut
  sections.push({
    id: 'view',
    label: 'View',
    items: [
      { role: 'forceReload' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      { role: 'toggleDevTools' },
    ],
  });

  sections.push({
    id: 'window',
    label: 'Window',
    items: isMac
      ? [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'close' }]
      : [{ role: 'minimize' }, { role: 'close' }],
  });

  return sections;
}

export function createDesktopBridgeInfo(
  versions: { electron?: string; node?: string; chrome?: string } = process.versions,
  platform: string = process.platform,
): Readonly<PharosDesktopBridgeInfo> {
  return Object.freeze({
    isDesktop: true as const,
    platform,
    versions: Object.freeze({
      electron: typeof versions.electron === 'string' ? versions.electron : null,
      node: typeof versions.node === 'string' ? versions.node : null,
      chrome: typeof versions.chrome === 'string' ? versions.chrome : null,
    }),
  });
}
