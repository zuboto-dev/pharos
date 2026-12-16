import { execFile } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const GITHUB_RELEASES_OWNER = 'zuboto-dev';
export const GITHUB_RELEASES_REPO = 'pharos';
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases`;
export const GITHUB_RELEASES_LATEST_API_URL = `https://api.github.com/repos/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/latest`;
export const DEFAULT_UPDATE_TIMEOUT_MS = 10_000;

export interface DesktopPreferences {
  checkUpdatesOnStartup: boolean;
}

export const DEFAULT_DESKTOP_PREFERENCES: Readonly<DesktopPreferences> = Object.freeze({
  checkUpdatesOnStartup: false,
});

export interface ElectronUpdaterUpdateInfo {
  readonly version?: string;
  readonly releaseName?: string | null;
  readonly releaseDate?: string;
  readonly releaseNotes?: string | Array<{ version?: string; note?: string | null }> | null;
}

export interface ElectronUpdaterCheckResult {
  readonly isUpdateAvailable?: boolean;
  readonly updateInfo?: ElectronUpdaterUpdateInfo;
}

export interface ElectronAutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<ElectronUpdaterCheckResult | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on?(event: 'error', listener: (err: Error) => void): unknown;
  off?(event: 'error', listener: (err: Error) => void): unknown;
  removeListener?(event: 'error', listener: (err: Error) => void): unknown;
}

export type DesktopUpdateCheckResult =
  | {
      readonly status: 'disabled';
      readonly currentVersion: string;
      readonly message: string;
    }
  | {
      readonly status: 'up-to-date';
      readonly currentVersion: string;
      readonly latestVersion: string;
      readonly source: 'electron-updater' | 'github-api';
    }
  | {
      readonly status: 'update-available';
      readonly currentVersion: string;
      readonly latestVersion: string;
      readonly releaseName: string;
      readonly releaseUrl: string;
      readonly publishedAt?: string;
      readonly notesSummary?: string;
      readonly canInstallInApp: boolean;
      readonly source: 'electron-updater' | 'github-api';
    }
  | {
      readonly status: 'error';
      readonly currentVersion: string;
      readonly message: string;
      readonly releasesUrl: string;
    };

export type DesktopUpdateDownloadResult =
  | {
      readonly ok: true;
      readonly version: string;
      readonly fallbackReleaseUrl: string;
      readonly install: (onAsyncError?: (message: string, fallbackReleaseUrl: string) => void) => {
        started: boolean;
        errorMessage?: string;
      };
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly fallbackReleaseUrl: string;
    };

export interface DesktopUpdateCheckOptions {
  currentVersion: string;
  isPackaged?: boolean;
  resourcesPath?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  loadElectronUpdater?: () => Promise<ElectronAutoUpdaterLike | null>;
  isInAppInstallSupported?: () => Promise<boolean> | boolean;
}

// ── Strict SemVer 2.0.0 parsing & comparison ─────────────────────────────────

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
  readonly normalized: string;
}

// Strict SemVer 2.0.0: rejects leading zeros on numeric core and numeric prerelease identifiers,
// and requires valid dot-separated build metadata tokens.
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const NUMERIC_IDENT_RE = /^(?:0|[1-9]\d*)$/;
const SAFE_TAG_RE = /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemverStrict(raw: string): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = SEMVER_RE.exec(cleaned);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  const normalized =
    prerelease.length > 0
      ? `${major}.${minor}.${patch}-${prerelease.join('.')}`
      : `${major}.${minor}.${patch}`;
  return { major, minor, patch, prerelease, normalized };
}

export function isPrereleaseVersion(version: string): boolean {
  const parsed = parseSemverStrict(version);
  return Boolean(parsed && parsed.prerelease.length > 0);
}

/**
 * Compares two strict SemVer 2.0.0 strings: returns 1 if `a > b`, -1 if `a < b`, 0 if equal,
 * or `null` when either string is not a valid semantic version.
 * Uses BigInt for arbitrarily long numeric prerelease identifiers to avoid float precision loss.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemverStrict(a);
  const pb = parseSemverStrict(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;

    const aNum = NUMERIC_IDENT_RE.test(ai);
    const bNum = NUMERIC_IDENT_RE.test(bi);
    if (aNum && bNum) {
      const aBig = BigInt(ai);
      const bBig = BigInt(bi);
      return aBig > bBig ? 1 : -1;
    }
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

// ── Preferences persistence (default opt-out: zero phone-home on startup) ────

export function sanitizeDesktopPreferences(raw: unknown): DesktopPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_DESKTOP_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  return {
    checkUpdatesOnStartup: obj['checkUpdatesOnStartup'] === true,
  };
}

export function loadDesktopPreferences(filePath: string): DesktopPreferences {
  try {
    if (!existsSync(filePath)) {
      return { ...DEFAULT_DESKTOP_PREFERENCES };
    }
    if (lstatSync(filePath).isSymbolicLink()) {
      return { ...DEFAULT_DESKTOP_PREFERENCES };
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return sanitizeDesktopPreferences(parsed);
  } catch {
    return { ...DEFAULT_DESKTOP_PREFERENCES };
  }
}

/**
 * Atomically persists desktop preferences and returns `true` only when the write
 * succeeded so callers never display stale toggle state after a failed opt-out.
 */
export function saveDesktopPreferences(filePath: string, prefs: DesktopPreferences): boolean {
  const clean = sanitizeDesktopPreferences(prefs);
  let tmpPath = '';
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
      return false;
    }
    tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, `${JSON.stringify(clean, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tmpPath, filePath);
    return true;
  } catch {
    if (tmpPath) {
      rmSync(tmpPath, { force: true });
    }
    return false;
  }
}

// ── Strict GitHub Releases URL & release note sanitization ───────────────────

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Allows ONLY canonical HTTPS release URLs under `https://github.com/zuboto-dev/pharos/releases`.
 */
export function isApprovedReleaseUrl(candidate: string): boolean {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || hasControlChars(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.hostname.toLowerCase() !== 'github.com') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.port !== '') return false;
  const expectedPrefix = `/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases`;
  return parsed.pathname === expectedPrefix || parsed.pathname.startsWith(`${expectedPrefix}/`);
}

export function buildCanonicalReleaseUrl(versionOrTag: string): string {
  const trimmed = versionOrTag.trim();
  if (SAFE_TAG_RE.test(trimmed)) {
    const tag = /^[vV]/.test(trimmed) ? trimmed : `v${trimmed}`;
    return `${GITHUB_RELEASES_PAGE_URL}/tag/${encodeURIComponent(tag)}`;
  }
  const parsed = parseSemverStrict(trimmed);
  if (!parsed) return GITHUB_RELEASES_PAGE_URL;
  return `${GITHUB_RELEASES_PAGE_URL}/tag/v${encodeURIComponent(parsed.normalized)}`;
}

export function isUpdateCheckDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env['PHAROS_DISABLE_UPDATE_CHECK']?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function summarizeReleaseNotes(raw: unknown): string | undefined {
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((entry) =>
        entry && typeof entry === 'object' && typeof (entry as { note?: unknown }).note === 'string'
          ? (entry as { note: string }).note
          : '',
      )
      .filter(Boolean)
      .join('\n');
  }
  if (!text) return undefined;

  const plain = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!plain) return undefined;
  return plain.length > 420 ? `${plain.slice(0, 417).trimEnd()}...` : plain;
}

// ── Native in-app installation support check (macOS signed bundle guard) ─────

function resolveMacAppBundlePath(execPath: string): string | null {
  const marker = '.app/';
  const idx = execPath.indexOf(marker);
  if (idx === -1) return null;
  return execPath.slice(0, idx + 4);
}

/**
 * Squirrel.Mac refuses in-app updates on unsigned or ad-hoc signed macOS bundles.
 * Checks `codesign` on macOS so unsigned open-source macOS builds cleanly offer
 * a browser release-page link instead of failing mid-install.
 */
export async function defaultIsInAppInstallSupported(
  platform: string = process.platform,
  execPath: string = process.execPath,
): Promise<boolean> {
  if (platform !== 'darwin') return true;
  const appBundle = resolveMacAppBundlePath(execPath);
  if (!appBundle) return false;
  try {
    await execFileAsync('codesign', ['--verify', '--strict', appBundle], { timeout: 3000 });
    const { stderr } = await execFileAsync('codesign', ['-dv', appBundle], { timeout: 3000 });
    if (/Signature=adhoc/i.test(stderr)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ── electron-updater dynamic loader & GitHub Releases fallback ───────────────

export async function defaultLoadElectronUpdater(): Promise<ElectronAutoUpdaterLike | null> {
  try {
    const mod = (await import('electron-updater')) as {
      autoUpdater?: ElectronAutoUpdaterLike;
      default?: { autoUpdater?: ElectronAutoUpdaterLike };
    };
    return mod.autoUpdater ?? mod.default?.autoUpdater ?? null;
  } catch {
    return null;
  }
}

function hasPackagedUpdateFeedConfig(resourcesPath?: string): boolean {
  const base =
    resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!base) return false;
  return existsSync(join(base, 'app-update.yml'));
}

async function checkViaGitHubReleasesApi(
  currentVersion: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<DesktopUpdateCheckResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;

  let res: Response;
  try {
    res = await fetchFn(GITHUB_RELEASES_LATEST_API_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Pharos-Desktop/${currentVersion.replace(/[^\w.+-]/g, '') || '0.0.0'}`,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      currentVersion,
      message: `Could not reach GitHub Releases (${detail}).`,
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  if (res.status === 404) {
    return {
      status: 'error',
      currentVersion,
      message: 'No published GitHub Release was found yet. Open the Releases page in your browser to check.',
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  if (res.status === 403 || res.status === 429) {
    return {
      status: 'error',
      currentVersion,
      message: 'GitHub API rate limit reached. Open the Releases page in your browser to check.',
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  if (!res.ok) {
    return {
      status: 'error',
      currentVersion,
      message: `GitHub Releases returned HTTP ${res.status}.`,
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return {
      status: 'error',
      currentVersion,
      message: 'GitHub Releases returned an unreadable response.',
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      status: 'error',
      currentVersion,
      message: 'Unexpected GitHub Releases response shape.',
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  const release = body as {
    tag_name?: unknown;
    name?: unknown;
    html_url?: unknown;
    body?: unknown;
    published_at?: unknown;
    draft?: unknown;
    prerelease?: unknown;
  };

  if (release.draft === true || (release.prerelease === true && !isPrereleaseVersion(currentVersion))) {
    return {
      status: 'up-to-date',
      currentVersion,
      latestVersion: currentVersion,
      source: 'github-api',
    };
  }

  const rawTag = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  const latestParsed = parseSemverStrict(rawTag);
  if (!latestParsed) {
    return {
      status: 'error',
      currentVersion,
      message: `Latest GitHub Release tag "${rawTag || 'missing'}" is not a valid version.`,
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
    };
  }

  const cmp = compareSemver(latestParsed.normalized, currentVersion);
  if (cmp === null || cmp <= 0) {
    return {
      status: 'up-to-date',
      currentVersion,
      latestVersion: latestParsed.normalized,
      source: 'github-api',
    };
  }

  const candidateUrl = typeof release.html_url === 'string' ? release.html_url.trim() : '';
  const releaseUrl = isApprovedReleaseUrl(candidateUrl)
    ? candidateUrl
    : buildCanonicalReleaseUrl(rawTag || latestParsed.normalized);
  const releaseName =
    typeof release.name === 'string' && release.name.trim()
      ? release.name.trim()
      : `Pharos v${latestParsed.normalized}`;
  const publishedAt =
    typeof release.published_at === 'string' && release.published_at.trim()
      ? release.published_at.trim()
      : undefined;
  const notesSummary = summarizeReleaseNotes(release.body);

  return {
    status: 'update-available',
    currentVersion,
    latestVersion: latestParsed.normalized,
    releaseName,
    releaseUrl,
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    ...(notesSummary !== undefined ? { notesSummary } : {}),
    canInstallInApp: false,
    source: 'github-api',
  };
}

/**
 * Checks for a newer Pharos Desktop release ONLY when explicitly invoked (opt-in):
 * - In packaged builds with `app-update.yml`, uses `electron-updater` with
 *   `autoDownload = false`, `autoInstallOnAppQuit = false`, and honors `isUpdateAvailable`.
 * - Verifies native in-app install eligibility (e.g., signed macOS bundle) before offering
 *   in-app download/install; unsigned macOS builds cleanly link to GitHub Releases.
 * - In unpackaged dev runs or builds without `app-update.yml`, falls back to a read-only
 *   HTTPS check against GitHub Releases (browser link only).
 */
export async function checkForDesktopUpdates(
  options: DesktopUpdateCheckOptions,
): Promise<{
  result: DesktopUpdateCheckResult;
  updater: ElectronAutoUpdaterLike | null;
}> {
  const currentParsed = parseSemverStrict(options.currentVersion);
  const currentVersion = currentParsed ? currentParsed.normalized : options.currentVersion.trim();

  if (isUpdateCheckDisabled(options.env)) {
    return {
      result: {
        status: 'disabled',
        currentVersion,
        message: 'Update checks are disabled via PHAROS_DISABLE_UPDATE_CHECK.',
      },
      updater: null,
    };
  }

  const canUseElectronUpdater =
    options.isPackaged === true && hasPackagedUpdateFeedConfig(options.resourcesPath);

  if (canUseElectronUpdater) {
    const loader = options.loadElectronUpdater ?? defaultLoadElectronUpdater;
    const updater = await loader();
    if (updater) {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.allowPrerelease = isPrereleaseVersion(currentVersion);
      updater.allowDowngrade = false;

      try {
        const check = await updater.checkForUpdates();
        const info = check?.updateInfo;
        const latestParsed = info?.version ? parseSemverStrict(info.version) : null;
        if (latestParsed) {
          // Honor electron-updater's own eligibility decision (OS compatibility, staged rollout, etc.)
          if (check?.isUpdateAvailable === false) {
            return {
              result: {
                status: 'up-to-date',
                currentVersion,
                latestVersion: currentVersion,
                source: 'electron-updater',
              },
              updater,
            };
          }
          const cmp = compareSemver(latestParsed.normalized, currentVersion);
          if (cmp !== null && cmp > 0) {
            const notesSummary = summarizeReleaseNotes(info?.releaseNotes);
            const publishedAt =
              typeof info?.releaseDate === 'string' && info.releaseDate.trim()
                ? info.releaseDate.trim()
                : undefined;
            const releaseName =
              typeof info?.releaseName === 'string' && info.releaseName.trim()
                ? info.releaseName.trim()
                : `Pharos v${latestParsed.normalized}`;
            const checkInstallSupport =
              options.isInAppInstallSupported ?? defaultIsInAppInstallSupported;
            const canInstallInApp = Boolean(await checkInstallSupport());
            return {
              result: {
                status: 'update-available',
                currentVersion,
                latestVersion: latestParsed.normalized,
                releaseName,
                releaseUrl: buildCanonicalReleaseUrl(info?.version ?? latestParsed.normalized),
                ...(publishedAt !== undefined ? { publishedAt } : {}),
                ...(notesSummary !== undefined ? { notesSummary } : {}),
                canInstallInApp,
                source: 'electron-updater',
              },
              updater: canInstallInApp ? updater : null,
            };
          }
          return {
            result: {
              status: 'up-to-date',
              currentVersion,
              latestVersion: latestParsed.normalized,
              source: 'electron-updater',
            },
            updater,
          };
        }
      } catch (err) {
        // Fall through to read-only GitHub Releases API check when feed metadata
        // (e.g. latest-mac.yml) is unavailable on an older or fork release.
        const msg = err instanceof Error ? err.message : String(err);
        const isFeedMissing = /404|not found|app-update\.yml|Cannot find latest/i.test(msg);
        if (!isFeedMissing) {
          return {
            result: {
              status: 'error',
              currentVersion,
              message: `Could not check for updates (${msg}).`,
              releasesUrl: GITHUB_RELEASES_PAGE_URL,
            },
            updater: null,
          };
        }
      }
    }
  }

  const fallbackResult = await checkViaGitHubReleasesApi(currentVersion, {
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });
  return { result: fallbackResult, updater: null };
}

/**
 * Single-flight coordinator for opt-in desktop update checks, explicit user-triggered downloads,
 * and error-monitored `quitAndInstall()` handoff.
 */
export function createDesktopUpdateCoordinator(options: DesktopUpdateCheckOptions) {
  let inFlightCheck: Promise<DesktopUpdateCheckResult> | null = null;
  let inFlightDownload: Promise<DesktopUpdateDownloadResult> | null = null;
  let activeUpdater: ElectronAutoUpdaterLike | null = null;
  let downloadableVersion: string | null = null;

  return {
    check(): Promise<DesktopUpdateCheckResult> {
      if (!inFlightCheck) {
        inFlightCheck = checkForDesktopUpdates(options)
          .then(({ result, updater }) => {
            // Never overwrite active updater state while an explicit download is already running.
            if (!inFlightDownload) {
              if (result.status === 'update-available' && result.canInstallInApp && updater) {
                activeUpdater = updater;
                downloadableVersion = result.latestVersion;
              } else {
                activeUpdater = null;
                downloadableVersion = null;
              }
            }
            return result;
          })
          .finally(() => {
            inFlightCheck = null;
          });
      }
      return inFlightCheck;
    },

    download(version: string, fallbackReleaseUrl: string): Promise<DesktopUpdateDownloadResult> {
      const safeFallback = isApprovedReleaseUrl(fallbackReleaseUrl)
        ? fallbackReleaseUrl
        : buildCanonicalReleaseUrl(version);

      if (!activeUpdater || downloadableVersion !== version) {
        return Promise.resolve({
          ok: false,
          message: 'In-app update installation is only available in signed packaged release builds.',
          fallbackReleaseUrl: safeFallback,
        });
      }

      if (!inFlightDownload) {
        const updater = activeUpdater;
        inFlightDownload = updater
          .downloadUpdate()
          .then(() => ({
            ok: true as const,
            version,
            fallbackReleaseUrl: safeFallback,
            install: (
              onAsyncError?: (message: string, releaseUrl: string) => void,
            ): { started: boolean; errorMessage?: string } => {
              const handleAsyncError = (err: Error) => {
                detachErrorListener();
                const detail = err instanceof Error ? err.message : String(err);
                onAsyncError?.(
                  `Could not install the update automatically (${detail}). Download the installer from GitHub Releases instead.`,
                  safeFallback,
                );
              };
              const detachErrorListener = () => {
                if (typeof updater.off === 'function') {
                  updater.off('error', handleAsyncError);
                } else if (typeof updater.removeListener === 'function') {
                  updater.removeListener('error', handleAsyncError);
                }
              };
              if (onAsyncError && typeof updater.on === 'function') {
                updater.on('error', handleAsyncError);
              }
              try {
                updater.quitAndInstall(false, true);
                return { started: true };
              } catch (err) {
                detachErrorListener();
                const detail = err instanceof Error ? err.message : String(err);
                return {
                  started: false,
                  errorMessage: `Could not launch the update installer (${detail}). Download the installer from GitHub Releases instead.`,
                };
              }
            },
          }))
          .catch((err) => {
            const detail = err instanceof Error ? err.message : String(err);
            return {
              ok: false as const,
              message: `Could not download or verify the update in-app (${detail}). Download the installer from GitHub Releases instead.`,
              fallbackReleaseUrl: safeFallback,
            };
          })
          .finally(() => {
            inFlightDownload = null;
          });
      }
      return inFlightDownload;
    },
  };
}
