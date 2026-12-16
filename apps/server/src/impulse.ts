import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findRawTextClose,
  MAX_REPORT_HTML_BYTES,
  parseOpenTag,
  stripJsCommentsPreservingStrings,
  validateReportCharts,
  validateReportDiagrams,
  validateReportMotions,
  validateVisualReportHtml,
} from '@pharos/schema';

export type ImpulseInstallSource = 'flag' | 'env' | 'sibling' | 'node_modules' | 'path' | 'npx';

export interface ImpulseInstallation {
  source: ImpulseInstallSource;
  packageName: string;
  /** Live version read from Impulse's package.json, or null when falling back to npx. */
  version: string | null;
  /** Resolved canonical root directory of the Impulse package/repo, or null for npx fallback. */
  rootDir: string | null;
  /** Resolved path to Impulse's CLI entrypoint (e.g. bin/impulse.mjs), or null for npx fallback. */
  binPath: string | null;
  /** Resolved path to Impulse's live skill directory (skills/impulse-pharos-video), or null if absent. */
  skillDir: string | null;
  /** Executable command used to invoke Impulse (`process.execPath` for local, `npx` for fallback). */
  command: string;
  /** Prefix arguments passed before Impulse subcommands (`[binPath]` or `['--yes', 'impulse-video']`). */
  prefixArgs: string[];
}

export interface ResolveImpulseOptions {
  impulseDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  pharosRoot?: string;
}

export type ImpulseSkillClient = 'antigravity' | 'claude' | 'codex' | 'cursor';

export interface ImpulseSkillAction {
  client: ImpulseSkillClient | 'shared';
  action: 'link' | 'copy' | 'update' | 'preserve' | 'remove' | 'skip';
  path: string;
  target: string | null;
  detail: string;
}

export interface SyncImpulseSkillOptions {
  impulseDir?: string;
  agents?: ImpulseSkillClient[];
  mode?: 'link' | 'copy';
  dryRun?: boolean;
  uninstall?: boolean;
  userHome?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  pharosRoot?: string;
}

export interface SyncImpulseSkillResult {
  installation: ImpulseInstallation;
  mode: 'link' | 'copy';
  dryRun: boolean;
  uninstall: boolean;
  actions: ImpulseSkillAction[];
}

export interface ImpulseEmbedBundle {
  mountId?: string;
  css: string;
  markup: string;
  script: string;
  [extra: string]: unknown;
}

export interface BuildImpulseEmbedOptions {
  sectionTitle?: string;
  sectionNumber?: number;
  posterFileId?: string;
  posterMobileFileId?: string;
  audioFileId?: string;
  assetFileIds?: Record<string, string>;
  /** Optional stable slot identifier emitted as `data-pharos-impulse-slot` for revision matching. */
  slot?: string;
  /** When true, omits `data-section` so heading-only (`<h2>`) templates retain all existing sections. */
  preserveHeadingOnlyNavigation?: boolean;
}

export interface DetectedImpulseThumbnails {
  desktop16x9: string | null;
  mobile9x16: string | null;
}

export interface WrapImpulseReportOptions extends BuildImpulseEmbedOptions {
  title: string;
  lead?: string;
  honestyNote?: string;
}

export interface MergeImpulseIntoReportOptions extends BuildImpulseEmbedOptions {
  /** Logical slot name for deterministic re-runs and multi-player templates (default: "walkthrough"). */
  slot?: string;
  /** True when the caller explicitly provided `--slot` (enforces matching marker if template uses slots). */
  explicitSlot?: boolean;
}

export interface MergedImpulseReportResult {
  html: string;
  byteLength: number;
  sha256: string;
  slot: string;
  mountId: string | null;
  impulseHash: string;
}

const IMPULSE_PACKAGE_NAME = 'impulse-video';
const IMPULSE_SKILL_NAME = 'impulse-pharos-video';
const IMPULSE_SKILL_REL = join('skills', IMPULSE_SKILL_NAME);
const IMPULSE_MANAGED_MARKER = '.pharos-impulse-managed';
const SAFE_FILE_ID_RE = /^[A-Za-z0-9_-]{2,80}$/;
const SAFE_SLOT_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SAFE_MOUNT_ID_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,255}$/;
const MERGE_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);
const MERGE_INERT_TAGS = new Set(['template', 'pre', 'code', 'textarea']);

function resolvePharosRepoRoot(override?: string): string {
  if (override) return resolve(override);
  const here = dirname(fileURLToPath(import.meta.url));
  // apps/server/src or apps/server/dist -> repo root is 3 levels up
  return resolve(here, '../../..');
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function resolveImpulseBinFromPackage(rootDir: string, pkg: Record<string, unknown>): string | null {
  const candidates: string[] = [];
  const binField = pkg['bin'];
  if (typeof binField === 'string' && binField.trim()) {
    candidates.push(resolve(rootDir, binField.trim()));
  } else if (binField && typeof binField === 'object' && !Array.isArray(binField)) {
    const record = binField as Record<string, unknown>;
    const preferred = record['impulse'];
    if (typeof preferred === 'string' && preferred.trim()) {
      candidates.push(resolve(rootDir, preferred.trim()));
    }
    for (const val of Object.values(record)) {
      if (typeof val === 'string' && val.trim()) {
        candidates.push(resolve(rootDir, val.trim()));
      }
    }
  }
  candidates.push(resolve(rootDir, 'bin', 'impulse.mjs'));

  const canonicalRoot = safeRealpath(rootDir) ?? resolve(rootDir);
  for (const candidate of candidates) {
    const real = safeRealpath(candidate);
    if (!real) continue;
    if (real !== canonicalRoot && !real.startsWith(`${canonicalRoot}${sep}`)) continue;
    try {
      if (statSync(real).isFile()) return real;
    } catch {
      // ignore
    }
  }
  return null;
}

function safeRealpath(targetPath: string): string | null {
  try {
    return realpathSync(targetPath);
  } catch {
    return null;
  }
}

function inspectImpulseRoot(
  candidateDir: string,
  source: Exclude<ImpulseInstallSource, 'npx'>,
): ImpulseInstallation | null {
  // Preserve stable non-dereferenced root/skill paths (e.g. node_modules/impulse-video or /opt/impulse)
  // while using realpathSync strictly for confinement verification so live symlinks follow package upgrades.
  const stableRoot = resolve(candidateDir);
  const realRoot = safeRealpath(stableRoot);
  if (!realRoot) return null;
  try {
    if (!statSync(realRoot).isDirectory()) return null;
  } catch {
    return null;
  }

  const pkgPath = join(realRoot, 'package.json');
  const pkg = readJsonFileSafe(pkgPath);
  if (!pkg) return null;

  const pkgName = typeof pkg['name'] === 'string' ? pkg['name'].trim() : '';
  const binPath = resolveImpulseBinFromPackage(realRoot, pkg);
  if (!binPath) return null;

  // Require either matching package name (`impulse-video`) or explicit flag/env override with impulse bin
  if (pkgName !== IMPULSE_PACKAGE_NAME && source !== 'flag' && source !== 'env') {
    return null;
  }

  const version =
    typeof pkg['version'] === 'string' && pkg['version'].trim() ? pkg['version'].trim() : null;
  const stableSkillDir = join(stableRoot, IMPULSE_SKILL_REL);
  const realSkill = safeRealpath(stableSkillDir);
  const hasSkill =
    realSkill !== null &&
    (realSkill === realRoot || realSkill.startsWith(`${realRoot}${sep}`)) &&
    existsSync(join(realSkill, 'SKILL.md')) &&
    statSync(join(realSkill, 'SKILL.md')).isFile();

  return {
    source,
    packageName: pkgName || IMPULSE_PACKAGE_NAME,
    version,
    rootDir: stableRoot,
    binPath,
    skillDir: hasSkill ? stableSkillDir : null,
    command: process.execPath,
    prefixArgs: [binPath],
  };
}

function findNodeModulesImpulse(startDir: string): ImpulseInstallation | null {
  let cur = resolve(startDir);
  for (let depth = 0; depth < 10; depth += 1) {
    const found = inspectImpulseRoot(join(cur, 'node_modules', IMPULSE_PACKAGE_NAME), 'node_modules');
    if (found) return found;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function findImpulseOnPath(env: NodeJS.ProcessEnv): ImpulseInstallation | null {
  const rawPath = env['PATH'] ?? env['Path'] ?? '';
  if (!rawPath) return null;
  const binNames = process.platform === 'win32' ? ['impulse.cmd', 'impulse.exe', 'impulse'] : ['impulse'];
  for (const dir of rawPath.split(delimiter).filter(Boolean)) {
    for (const binName of binNames) {
      const candidate = join(dir, binName);
      if (!existsSync(candidate)) continue;

      // 1. If the binary on PATH is a symlink (standard Unix npm -g, Homebrew, or multi-hop user symlink),
      //    follow the symlink chain AND its canonical realpath BEFORE checking prefix node_modules shims,
      //    so an unrelated prefix installation can never shadow what the symlink actually executes.
      let isSymlink = false;
      try {
        isSymlink = lstatSync(candidate).isSymbolicLink();
      } catch {
        isSymlink = false;
      }

      if (isSymlink) {
        try {
          let curLink = candidate;
          const visitedLinks = new Set<string>([resolve(curLink)]);
          for (let hop = 0; hop < 16; hop += 1) {
            const rawLink = readlinkSync(curLink);
            const nextLink = isAbsolute(rawLink) ? resolve(rawLink) : resolve(dirname(curLink), rawLink);
            let curDir = dirname(nextLink);
            for (let up = 0; up < 3; up += 1) {
              const found = inspectImpulseRoot(curDir, 'path');
              if (found) return found;
              const parent = dirname(curDir);
              if (parent === curDir) break;
              curDir = parent;
            }
            if (visitedLinks.has(nextLink)) break;
            visitedLinks.add(nextLink);
            if (!lstatSync(nextLink).isSymbolicLink()) break;
            curLink = nextLink;
          }
        } catch {
          // Fall through to canonical realpath inspection
        }

        const realBin = safeRealpath(candidate);
        if (realBin) {
          // Support symlinked wrapper scripts whose canonical target lives in another prefix's bin/
          const realPrefixCandidates = [
            join(dirname(realBin), 'node_modules', IMPULSE_PACKAGE_NAME),
            resolve(dirname(realBin), '..', 'lib', 'node_modules', IMPULSE_PACKAGE_NAME),
            resolve(dirname(realBin), '..', 'node_modules', IMPULSE_PACKAGE_NAME),
          ];
          for (const prefixRoot of realPrefixCandidates) {
            const fromRealPrefix = inspectImpulseRoot(prefixRoot, 'path');
            if (fromRealPrefix) return fromRealPrefix;
          }

          let cur = dirname(realBin);
          for (let up = 0; up < 3; up += 1) {
            const found = inspectImpulseRoot(cur, 'path');
            if (found) return found;
            const parent = dirname(cur);
            if (parent === cur) break;
            cur = parent;
          }
        }
        continue;
      }

      // 2. For non-symlink shims (e.g. Windows npm `impulse.cmd` or POSIX wrapper scripts),
      //    check global prefix node_modules layouts first, then walk up from the binary's realpath.
      const stablePrefixCandidates = [
        join(dir, 'node_modules', IMPULSE_PACKAGE_NAME),
        resolve(dir, '..', 'lib', 'node_modules', IMPULSE_PACKAGE_NAME),
        resolve(dir, '..', 'node_modules', IMPULSE_PACKAGE_NAME),
      ];
      for (const prefixRoot of stablePrefixCandidates) {
        const fromStable = inspectImpulseRoot(prefixRoot, 'path');
        if (fromStable) return fromStable;
      }

      const realBin = safeRealpath(candidate);
      if (!realBin) continue;
      const fromRealPrefix = inspectImpulseRoot(
        join(dirname(realBin), 'node_modules', IMPULSE_PACKAGE_NAME),
        'path',
      );
      if (fromRealPrefix) return fromRealPrefix;

      let cur = dirname(realBin);
      for (let up = 0; up < 3; up += 1) {
        const found = inspectImpulseRoot(cur, 'path');
        if (found) return found;
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    }
  }
  return null;
}

function resolveNpxFallback(env: NodeJS.ProcessEnv): { command: string; prefixArgs: string[] } {
  if (process.platform === 'win32') {
    // Invoke npm's npx-cli.js directly via node.exe (shell: false) instead of spawning npx.cmd
    const nodeDir = dirname(process.execPath);
    const candidates = [
      join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
      join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    ];
    const rawPath = env['PATH'] ?? env['Path'] ?? '';
    for (const dir of rawPath.split(delimiter).filter(Boolean)) {
      candidates.push(join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js'));
    }
    for (const cliJs of candidates) {
      if (existsSync(cliJs)) {
        return { command: process.execPath, prefixArgs: [cliJs, '--yes', IMPULSE_PACKAGE_NAME] };
      }
    }
  }
  return { command: 'npx', prefixArgs: ['--yes', IMPULSE_PACKAGE_NAME] };
}

/**
 * Dynamically discovers the live Impulse installation without vendoring code or pinning versions:
 * 1. Explicit `--impulse-dir` flag
 * 2. `PHAROS_IMPULSE_DIR` environment variable
 * 3. Sibling workspace checkout (`../impulse` next to Pharos or cwd)
 * 4. `node_modules/impulse-video`
 * 5. Global `impulse` binary on `PATH`
 * 6. `npx --yes impulse-video` fallback (always pulls latest published release)
 */
export function resolveImpulseInstallation(
  options: ResolveImpulseOptions = {},
): ImpulseInstallation {
  const env = options.env ?? process.env;
  const cwd = resolve(options.cwd ?? process.cwd());
  const pharosRoot = resolvePharosRepoRoot(options.pharosRoot);

  if (options.impulseDir) {
    const found = inspectImpulseRoot(options.impulseDir, 'flag');
    if (!found) {
      throw new Error(
        `Invalid --impulse-dir "${options.impulseDir}": expected an Impulse package directory with package.json and CLI entrypoint (e.g. bin/impulse.mjs).`,
      );
    }
    return found;
  }

  const envDir = env['PHAROS_IMPULSE_DIR']?.trim();
  if (envDir) {
    const found = inspectImpulseRoot(envDir, 'env');
    if (!found) {
      throw new Error(
        `Invalid PHAROS_IMPULSE_DIR "${envDir}": expected an Impulse package directory with package.json and CLI entrypoint (e.g. bin/impulse.mjs).`,
      );
    }
    return found;
  }

  const siblingCandidates = [
    resolve(pharosRoot, '..', 'impulse'),
    resolve(cwd, '..', 'impulse'),
    resolve(cwd, 'impulse'),
  ];
  const seenCandidates = new Set<string>();
  for (const dir of siblingCandidates) {
    if (seenCandidates.has(dir)) continue;
    seenCandidates.add(dir);
    const found = inspectImpulseRoot(dir, 'sibling');
    if (found) return found;
  }

  const fromCwdModules = findNodeModulesImpulse(cwd);
  if (fromCwdModules) return fromCwdModules;

  const fromPharosModules = findNodeModulesImpulse(pharosRoot);
  if (fromPharosModules) return fromPharosModules;

  const fromPath = findImpulseOnPath(env);
  if (fromPath) return fromPath;

  const npxFallback = resolveNpxFallback(env);
  return {
    source: 'npx',
    packageName: IMPULSE_PACKAGE_NAME,
    version: null,
    rootDir: null,
    binPath: null,
    skillDir: null,
    command: npxFallback.command,
    prefixArgs: npxFallback.prefixArgs,
  };
}

function pathExistsNoFollow(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return false;
    throw err;
  }
}

function isEmptyPlainDir(dirPath: string): boolean {
  try {
    const st = lstatSync(dirPath);
    return !st.isSymbolicLink() && st.isDirectory() && readdirSync(dirPath).length === 0;
  } catch {
    return false;
  }
}

function isImpulseSkillSymlink(
  linkPath: string,
  expectedSkillDir?: string | null,
): { isLink: boolean; pointsToImpulse: boolean; resolvedTarget: string | null } {
  try {
    const st = lstatSync(linkPath);
    if (!st.isSymbolicLink()) return { isLink: false, pointsToImpulse: false, resolvedTarget: null };
    const rawTarget = readlinkSync(linkPath);
    const absTarget = isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(dirname(linkPath), rawTarget);
    const normalized = absTarget.replace(/\\/g, '/');
    const real = safeRealpath(linkPath);

    let pointsToImpulse = false;
    if (expectedSkillDir) {
      const resolvedExpected = resolve(expectedSkillDir);
      const realExpected = safeRealpath(expectedSkillDir);
      if (real !== null && realExpected !== null) {
        if (real === realExpected) pointsToImpulse = true;
      } else if (absTarget === resolvedExpected) {
        pointsToImpulse = true;
      }
    }
    if (!pointsToImpulse && normalized.endsWith(`/skills/${IMPULSE_SKILL_NAME}`)) {
      const candidateRoot = dirname(dirname(absTarget));
      if (real !== null) {
        const normalizedReal = real.replace(/\\/g, '/');
        const directPkg = inspectImpulseRoot(candidateRoot, 'path');
        const directRealRoot = directPkg ? safeRealpath(candidateRoot) : null;
        const confinedToDirectPkg =
          directRealRoot !== null &&
          (real === directRealRoot || real.startsWith(`${directRealRoot}${sep}`));
        const canonicalPkgMatches =
          normalizedReal.endsWith(`/skills/${IMPULSE_SKILL_NAME}`) &&
          inspectImpulseRoot(dirname(dirname(real)), 'path') !== null;
        pointsToImpulse = confinedToDirectPkg || canonicalPkgMatches;
      } else {
        // Broken symlink (e.g. Impulse checkout moved/removed): only treat as Impulse-managed
        // if it targeted `<impulse|impulse-video>/skills/impulse-pharos-video`.
        const rootBase = basename(candidateRoot).toLowerCase();
        pointsToImpulse = rootBase === 'impulse' || rootBase === IMPULSE_PACKAGE_NAME;
      }
    }
    return { isLink: true, pointsToImpulse, resolvedTarget: real ?? absTarget };
  } catch {
    return { isLink: false, pointsToImpulse: false, resolvedTarget: null };
  }
}

interface ManagedCopySnapshot {
  ok: true;
  files: Record<string, string>;
  dirs: string[];
}

type ManagedCopyInspection =
  | { state: 'not-managed' }
  | { state: 'modified' }
  | { state: 'clean'; files: Record<string, string>; dirs: string[] };

function isSafeRelativeManifestEntry(relPath: string): boolean {
  if (!relPath || isAbsolute(relPath)) return false;
  // Never rewrite literal POSIX backslashes; validate exact OS-native path segments.
  const parts = relPath.split(sep);
  return parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

function scanManagedCopyTree(rootDir: string): ManagedCopySnapshot | { ok: false } {
  const files: Record<string, string> = {};
  const dirs: string[] = [];

  const walk = (dir: string): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(rootDir, abs);
      if (dir === rootDir && entry.name === IMPULSE_MANAGED_MARKER) {
        if (!entry.isFile() || entry.isSymbolicLink()) return false;
        continue;
      }
      if (entry.isSymbolicLink()) return false;
      if (!isSafeRelativeManifestEntry(rel)) return false;
      if (entry.isDirectory()) {
        dirs.push(rel);
        if (!walk(abs)) return false;
      } else if (entry.isFile()) {
        const digest = createHash('sha256').update(readFileSync(abs)).digest('hex');
        files[rel] = digest;
      } else {
        return false;
      }
    }
    return true;
  };

  if (!walk(rootDir)) return { ok: false };
  return { ok: true, files, dirs };
}

function inspectManagedImpulseCopyDir(dirPath: string): ManagedCopyInspection {
  try {
    const st = lstatSync(dirPath);
    if (!st.isDirectory()) return { state: 'not-managed' };
    const marker = join(dirPath, IMPULSE_MANAGED_MARKER);
    if (!existsSync(marker) || !lstatSync(marker).isFile()) return { state: 'not-managed' };

    const parsed = JSON.parse(readFileSync(marker, 'utf8')) as {
      manifestVersion?: unknown;
      files?: unknown;
      dirs?: unknown;
    };
    const isV1 = parsed.manifestVersion === 1;
    const isV2 = parsed.manifestVersion === 2;
    if (
      (!isV1 && !isV2) ||
      !parsed.files ||
      typeof parsed.files !== 'object' ||
      Array.isArray(parsed.files) ||
      (isV2 && !Array.isArray(parsed.dirs))
    ) {
      return { state: 'modified' };
    }
    const rawFiles = parsed.files as Record<string, unknown>;
    const verifiedFiles: Record<string, string> = {};
    const derivedDirSet = new Set<string>();
    for (const [rawRelPath, hash] of Object.entries(rawFiles)) {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return { state: 'modified' };
      // Legacy v1 manifests may use either `/` or native `sep` on Windows; accept both after validating segments.
      let relPath = rawRelPath;
      if (isV1 && sep !== '/' && rawRelPath.includes('/') && !rawRelPath.includes('\\')) {
        if (rawRelPath.startsWith('/')) return { state: 'modified' };
        const v1Parts = rawRelPath.split('/');
        if (!v1Parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')) return { state: 'modified' };
        relPath = v1Parts.join(sep);
      }
      if (!isSafeRelativeManifestEntry(relPath)) return { state: 'modified' };
      verifiedFiles[relPath] = hash;
      const parts = relPath.split(sep);
      for (let i = 1; i < parts.length; i += 1) {
        derivedDirSet.add(parts.slice(0, i).join(sep));
      }
    }
    const verifiedDirSet = new Set<string>();
    if (Array.isArray(parsed.dirs)) {
      for (const d of parsed.dirs) {
        if (typeof d !== 'string' || !isSafeRelativeManifestEntry(d)) return { state: 'modified' };
        verifiedDirSet.add(d);
      }
    } else {
      // Backwards-compatible support for manifestVersion 1 copies written without explicit `dirs`
      for (const d of derivedDirSet) verifiedDirSet.add(d);
    }

    const actual = scanManagedCopyTree(dirPath);
    if (!actual.ok) return { state: 'modified' };

    // Every present file and directory must belong to the manifest with exact SHA-256 parity.
    // A subset (e.g. after an interrupted install) contains zero user additions/edits and stays cleanly repairable.
    for (const [relPath, digest] of Object.entries(actual.files)) {
      if (verifiedFiles[relPath] !== digest) return { state: 'modified' };
    }
    for (const d of actual.dirs) {
      if (!verifiedDirSet.has(d)) return { state: 'modified' };
    }

    return { state: 'clean', files: actual.files, dirs: actual.dirs };
  } catch {
    return { state: 'modified' };
  }
}

/**
 * Atomically moves `dirPath` out of the live skill path into a private sibling staging directory
 * BEFORE re-verifying the manifest SHA-256 hashes and deleting files. If anything changed prior
 * to the rename, restores `dirPath` atomically and reports `'modified'` so user edits are never lost.
 */
function removeCleanManagedImpulseCopyDir(dirPath: string): 'removed' | 'modified' {
  const stagingDir = join(
    dirname(dirPath),
    `.${basename(dirPath)}.pharos-rm-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  renameSync(dirPath, stagingDir);
  let deletedAny = false;
  try {
    const rechecked = inspectManagedImpulseCopyDir(stagingDir);
    if (rechecked.state !== 'clean') {
      renameSync(stagingDir, dirPath);
      return 'modified';
    }
    for (const relPath of Object.keys(rechecked.files)) {
      unlinkSync(join(stagingDir, relPath));
      deletedAny = true;
    }
    const marker = join(stagingDir, IMPULSE_MANAGED_MARKER);
    if (pathExistsNoFollow(marker)) {
      const mst = lstatSync(marker);
      if (!mst.isSymbolicLink() && mst.isFile()) {
        unlinkSync(marker);
        deletedAny = true;
      }
    }
    const dirsDeepestFirst = [...rechecked.dirs].sort((a, b) => b.split(sep).length - a.split(sep).length);
    for (const relDir of dirsDeepestFirst) {
      rmdirSync(join(stagingDir, relDir));
      deletedAny = true;
    }
    rmdirSync(stagingDir);
    deletedAny = true;
    return 'removed';
  } catch (err) {
    // Only restore back to the live path if no files were deleted yet; never restore a half-deleted directory.
    if (!deletedAny && !pathExistsNoFollow(dirPath) && pathExistsNoFollow(stagingDir)) {
      try {
        renameSync(stagingDir, dirPath);
      } catch {
        // Best-effort restore before surfacing original filesystem error
      }
    }
    throw err;
  }
}

function resolveSkillTargets(
  userHome: string,
  agents?: readonly ImpulseSkillClient[],
): Array<{ client: ImpulseSkillClient | 'shared'; path: string }> {
  const targets: Array<{ client: ImpulseSkillClient | 'shared'; path: string }> = [];
  const seen = new Set<string>();
  const add = (client: ImpulseSkillClient | 'shared', p: string) => {
    const resolved = resolve(p);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    targets.push({ client, path: resolved });
  };

  if (agents && agents.length > 0) {
    for (const agent of agents) {
      if (agent === 'claude') {
        add('claude', join(userHome, '.claude', 'skills', IMPULSE_SKILL_NAME));
      } else {
        // Antigravity, Codex, and Cursor all read ~/.agents/skills/<name>/SKILL.md
        add('shared', join(userHome, '.agents', 'skills', IMPULSE_SKILL_NAME));
      }
    }
    return targets;
  }

  // Auto-detect installed agent homes without touching Cursor configs unless requested
  const hasSharedAgentHome =
    existsSync(join(userHome, '.agents')) ||
    existsSync(join(userHome, '.gemini')) ||
    existsSync(join(userHome, '.codex'));
  if (hasSharedAgentHome) {
    add('shared', join(userHome, '.agents', 'skills', IMPULSE_SKILL_NAME));
  }
  if (existsSync(join(userHome, '.claude'))) {
    add('claude', join(userHome, '.claude', 'skills', IMPULSE_SKILL_NAME));
  }
  return targets;
}

/**
 * Inspects current agent skill directories to see whether `impulse-pharos-video` is live-linked
 * or synced to the active Impulse checkout.
 */
export function inspectLinkedImpulseSkills(
  userHome = homedir(),
  expectedSkillDir?: string | null,
): Array<{ path: string; state: 'live-link' | 'stale-link' | 'managed-copy' | 'unmanaged' | 'missing'; target: string | null }> {
  const candidates = [
    join(resolve(userHome), '.agents', 'skills', IMPULSE_SKILL_NAME),
    join(resolve(userHome), '.claude', 'skills', IMPULSE_SKILL_NAME),
  ];
  const expectedReal = expectedSkillDir ? safeRealpath(expectedSkillDir) : null;
  return candidates.map((p) => {
    if (!pathExistsNoFollow(p)) return { path: p, state: 'missing', target: null };
    const linkInfo = isImpulseSkillSymlink(p, expectedSkillDir);
    if (linkInfo.isLink) {
      const targetReal = safeRealpath(p);
      const matches = Boolean(expectedReal && targetReal && expectedReal === targetReal);
      if (matches) {
        return { path: p, state: 'live-link', target: linkInfo.resolvedTarget };
      }
      return {
        path: p,
        state: linkInfo.pointsToImpulse ? 'stale-link' : 'unmanaged',
        target: linkInfo.resolvedTarget,
      };
    }
    const managedInspection = inspectManagedImpulseCopyDir(p);
    if (managedInspection.state !== 'not-managed') {
      return { path: p, state: 'managed-copy', target: null };
    }
    return { path: p, state: 'unmanaged', target: null };
  });
}

/**
 * Links (default on POSIX) or copies Impulse's live `skills/impulse-pharos-video` directory into
 * local agent skill directories so Antigravity, Claude Code, and Codex always read the latest
 * Impulse skill instructions automatically as Impulse evolves.
 */
export function syncImpulseSkill(options: SyncImpulseSkillOptions = {}): SyncImpulseSkillResult {
  const userHome = resolve(options.userHome ?? homedir());
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const requestedMode: 'link' | 'copy' =
    options.mode ?? (process.platform === 'win32' ? 'copy' : 'link');

  let installation: ImpulseInstallation;
  try {
    installation = resolveImpulseInstallation({
      ...(options.impulseDir !== undefined ? { impulseDir: options.impulseDir } : {}),
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.pharosRoot !== undefined ? { pharosRoot: options.pharosRoot } : {}),
    });
  } catch (err) {
    // Allow --uninstall to clean up stale symlinks/copies even after Impulse has been moved or removed.
    if (!uninstall) throw err;
    const npxFallback = resolveNpxFallback(options.env ?? process.env);
    installation = {
      source: 'npx',
      packageName: IMPULSE_PACKAGE_NAME,
      version: null,
      rootDir: null,
      binPath: null,
      skillDir: null,
      command: npxFallback.command,
      prefixArgs: npxFallback.prefixArgs,
    };
  }

  const targets = resolveSkillTargets(userHome, options.agents);
  const actions: ImpulseSkillAction[] = [];

  if (uninstall) {
    for (const target of targets) {
      if (!pathExistsNoFollow(target.path)) {
        actions.push({
          client: target.client,
          action: 'skip',
          path: target.path,
          target: null,
          detail: 'not installed',
        });
        continue;
      }
      const linkInfo = isImpulseSkillSymlink(target.path, installation.skillDir);
      if (linkInfo.isLink && linkInfo.pointsToImpulse) {
        if (!dryRun) unlinkSync(target.path);
        actions.push({
          client: target.client,
          action: 'remove',
          path: target.path,
          target: linkInfo.resolvedTarget,
          detail: 'removed live Impulse skill symlink',
        });
        continue;
      }
      const managedInspection = inspectManagedImpulseCopyDir(target.path);
      if (managedInspection.state === 'clean') {
        const outcome = dryRun ? 'removed' : removeCleanManagedImpulseCopyDir(target.path);
        if (outcome === 'modified') {
          actions.push({
            client: target.client,
            action: 'preserve',
            path: target.path,
            target: null,
            detail: 'preserved Pharos-managed Impulse skill copy with local additions or edits',
          });
          continue;
        }
        actions.push({
          client: target.client,
          action: 'remove',
          path: target.path,
          target: null,
          detail: 'removed Pharos-managed Impulse skill copy',
        });
        continue;
      }
      if (managedInspection.state === 'modified') {
        actions.push({
          client: target.client,
          action: 'preserve',
          path: target.path,
          target: null,
          detail: 'preserved Pharos-managed Impulse skill copy with local additions or edits',
        });
        continue;
      }
      actions.push({
        client: target.client,
        action: 'preserve',
        path: target.path,
        target: linkInfo.resolvedTarget,
        detail: 'preserved unmanaged existing skill entry',
      });
    }
    return { installation, mode: requestedMode, dryRun, uninstall: true, actions };
  }

  if (!installation.skillDir) {
    throw new Error(
      `No local Impulse skill directory (${IMPULSE_SKILL_REL}) found (resolved source: ${installation.source}). Pass --impulse-dir <path> or set PHAROS_IMPULSE_DIR.`,
    );
  }

  // Link to the stable (non-dereferenced) skill path so package-manager upgrades via symlink swap are followed automatically.
  const targetSkillDir = resolve(installation.skillDir);
  const versionLabel = installation.version ? `v${installation.version}` : 'local';

  for (const target of targets) {
    const parentDir = dirname(target.path);
    const exists = pathExistsNoFollow(target.path);
    let reuseEmptyCopyDir = false;

    if (exists) {
      const linkInfo = isImpulseSkillSymlink(target.path, targetSkillDir);
      const managedInspection = inspectManagedImpulseCopyDir(target.path);

      if (linkInfo.isLink && !linkInfo.pointsToImpulse) {
        actions.push({
          client: target.client,
          action: 'preserve',
          path: target.path,
          target: linkInfo.resolvedTarget,
          detail: 'preserved custom symlink pointing outside Impulse',
        });
        continue;
      }
      if (!linkInfo.isLink && managedInspection.state === 'not-managed') {
        if (requestedMode === 'copy' && isEmptyPlainDir(target.path)) {
          // Self-heal an empty directory (e.g. from a prior interrupted copy install) without deleting it.
          reuseEmptyCopyDir = true;
        } else {
          actions.push({
            client: target.client,
            action: 'preserve',
            path: target.path,
            target: null,
            detail: 'preserved unmanaged existing skill directory',
          });
          continue;
        }
      }
      if (!linkInfo.isLink && managedInspection.state === 'modified') {
        actions.push({
          client: target.client,
          action: 'preserve',
          path: target.path,
          target: null,
          detail: 'preserved Pharos-managed Impulse skill copy with local additions or edits',
        });
        continue;
      }
      const existingRawTarget = linkInfo.isLink
        ? (() => {
            const raw = readlinkSync(target.path);
            return isAbsolute(raw) ? resolve(raw) : resolve(dirname(target.path), raw);
          })()
        : null;
      if (requestedMode === 'link' && linkInfo.isLink && existingRawTarget === targetSkillDir) {
        actions.push({
          client: target.client,
          action: 'preserve',
          path: target.path,
          target: targetSkillDir,
          detail: `already live-linked to Impulse ${versionLabel}`,
        });
        continue;
      }
      if (!dryRun) {
        if (linkInfo.isLink) unlinkSync(target.path);
        else if (managedInspection.state === 'clean') {
          const outcome = removeCleanManagedImpulseCopyDir(target.path);
          if (outcome === 'modified') {
            actions.push({
              client: target.client,
              action: 'preserve',
              path: target.path,
              target: null,
              detail: 'preserved Pharos-managed Impulse skill copy with local additions or edits',
            });
            continue;
          }
        }
      }
    }

    if (!dryRun) {
      mkdirSync(parentDir, { recursive: true });
    }

    let usedMode: 'link' | 'copy' = requestedMode;
    if (requestedMode === 'link') {
      if (!dryRun) {
        try {
          symlinkSync(targetSkillDir, target.path, process.platform === 'win32' ? 'junction' : 'dir');
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
            usedMode = 'copy';
          } else {
            throw err;
          }
        }
      }
    }

    if (usedMode === 'copy' && !dryRun) {
      // Stage into a private sibling directory before moving into place so we never overwrite
      // a concurrently created directory or incorporate unrelated files into the managed manifest.
      const copyStagingDir = join(
        parentDir,
        `.${basename(target.path)}.pharos-copy-${process.pid}-${randomBytes(6).toString('hex')}`,
      );
      let stagedCleaned = false;
      const cleanupCopyStaging = () => {
        if (stagedCleaned) return;
        stagedCleaned = true;
        try {
          if (!pathExistsNoFollow(copyStagingDir)) return;
          const snap = scanManagedCopyTree(copyStagingDir);
          if (snap.ok) {
            for (const relPath of Object.keys(snap.files)) unlinkSync(join(copyStagingDir, relPath));
            const mk = join(copyStagingDir, IMPULSE_MANAGED_MARKER);
            if (pathExistsNoFollow(mk)) unlinkSync(mk);
            const deepest = [...snap.dirs].sort((a, b) => b.split(sep).length - a.split(sep).length);
            for (const d of deepest) rmdirSync(join(copyStagingDir, d));
            rmdirSync(copyStagingDir);
          }
        } catch {
          // Best-effort cleanup of private staging directory; never mask install errors
        }
      };
      const placeFileExclusively = (src: string, dest: string) => {
        try {
          // Single atomic hard-link on the same filesystem: fails with EEXIST if dest exists and never truncates.
          linkSync(src, dest);
        } catch (linkErr) {
          const code = (linkErr as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV') {
            // Non-hardlink or cross-filesystem fallback: preserve O_EXCL guarantee and source permissions.
            const mode = statSync(src).mode & 0o777;
            const buf = readFileSync(src);
            const fd = openSync(
              dest,
              fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
              mode,
            );
            try {
              writeFileSync(fd, buf);
            } finally {
              closeSync(fd);
            }
          } else {
            throw linkErr;
          }
        }
      };
      try {
        cpSync(targetSkillDir, copyStagingDir, { recursive: true, dereference: true });
        const copiedTree = scanManagedCopyTree(copyStagingDir);
        if (!copiedTree.ok) {
          throw new Error(`Failed to verify staged Impulse skill copy from "${targetSkillDir}".`);
        }
        const stagedMarker = join(copyStagingDir, IMPULSE_MANAGED_MARKER);
        writeFileSync(
          stagedMarker,
          JSON.stringify(
            {
              manifestVersion: 2,
              source: targetSkillDir,
              version: installation.version,
              syncedAt: new Date().toISOString(),
              files: copiedTree.files,
              dirs: copiedTree.dirs,
            },
            null,
            2,
          ) + '\n',
          'utf8',
        );
        // Atomically claim target.path with mkdirSync, or re-verify empty plain dir immediately after staging.
        if (reuseEmptyCopyDir) {
          if (!isEmptyPlainDir(target.path)) {
            actions.push({
              client: target.client,
              action: 'preserve',
              path: target.path,
              target: null,
              detail: 'preserved skill directory populated or replaced during staging',
            });
            continue;
          }
        } else {
          try {
            mkdirSync(target.path);
          } catch (mkdirErr) {
            if ((mkdirErr as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') {
              actions.push({
                client: target.client,
                action: 'preserve',
                path: target.path,
                target: null,
                detail: 'preserved concurrently created skill directory',
              });
              continue;
            }
            throw mkdirErr;
          }
        }
        // Place the complete manifest ONCE FIRST via atomic linkSync (or O_EXCL fallback),
        // then place subdirs and files exclusively — every placed entry is already tracked in the manifest.
        placeFileExclusively(stagedMarker, join(target.path, IMPULSE_MANAGED_MARKER));

        const dirsShallowFirst = [...copiedTree.dirs].sort(
          (a, b) => a.split(sep).length - b.split(sep).length,
        );
        for (const relDir of dirsShallowFirst) {
          mkdirSync(join(target.path, relDir));
        }
        for (const relPath of Object.keys(copiedTree.files)) {
          placeFileExclusively(join(copyStagingDir, relPath), join(target.path, relPath));
        }
      } finally {
        cleanupCopyStaging();
      }
    }

    actions.push({
      client: target.client,
      action: exists ? 'update' : usedMode,
      path: target.path,
      target: targetSkillDir,
      detail:
        usedMode === 'link'
          ? `live-linked to Impulse ${versionLabel} (tracks future updates automatically)`
          : `copied from Impulse ${versionLabel} (re-run pharos impulse sync-skill after updates)`,
    });
  }

  return { installation, mode: requestedMode, dryRun, uninstall: false, actions };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function assertSafeFileId(fileId: string, label: string): string {
  const trimmed = fileId.trim();
  if (!SAFE_FILE_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid ${label} "${fileId}": expected 2-80 characters matching [A-Za-z0-9_-].`,
    );
  }
  return trimmed;
}

/**
 * Finds the opening `{` index of an active (non-commented, non-string, non-template, non-regex)
 * `const DATA = {` declaration using the index-preserving comment-blanked script copy.
 */
function findActiveConstDataObjectStart(blankedScript: string): number {
  const len = blankedScript.length;
  let i = 0;
  let expectRegex = true;
  let prevKind: 'stmt' | 'expr-op' | 'value' | 'control-close' | 'arrow' | 'colon' | 'dot' = 'stmt';
  let pendingControlParen = false;
  const parenAfterControl: boolean[] = [];
  const braceKinds: Array<'block' | 'object' | 'template'> = [];
  const isIdentStart = (c: number) =>
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
  const isIdentChar = (c: number) => isIdentStart(c) || (c >= 48 && c <= 57);
  const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
  const controlKeywords = new Set(['if', 'while', 'for', 'with']);
  const regexKeywords = new Set([
    'return',
    'case',
    'throw',
    'in',
    'of',
    'typeof',
    'void',
    'delete',
    'yield',
    'await',
    'else',
    'do',
  ]);
  const exprObjectKeywords = new Set([
    'return',
    'throw',
    'in',
    'of',
    'typeof',
    'void',
    'delete',
    'yield',
    'await',
  ]);

  const consumeTemplateSegment = (startIdx: number) => {
    let p = startIdx;
    while (p < len) {
      const c = blankedScript[p]!;
      if (c === '\\' && p + 1 < len) {
        p += 2;
        continue;
      }
      if (c === '$' && p + 1 < len && blankedScript[p + 1] === '{') {
        braceKinds.push('template');
        expectRegex = true;
        prevKind = 'expr-op';
        pendingControlParen = false;
        i = p + 2;
        return;
      }
      p += 1;
      if (c === '`') {
        expectRegex = false;
        prevKind = 'value';
        pendingControlParen = false;
        i = p;
        return;
      }
    }
    i = len;
  };

  while (i < len) {
    const ch = blankedScript[i]!;
    if (ch === '"' || ch === "'") {
      const q = ch;
      i += 1;
      while (i < len) {
        if (blankedScript[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        const cur = blankedScript[i]!;
        i += 1;
        if (cur === q) break;
      }
      expectRegex = false;
      prevKind = 'value';
      pendingControlParen = false;
      continue;
    }
    if (ch === '`') {
      consumeTemplateSegment(i + 1);
      continue;
    }
    if (ch === '/' && expectRegex) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const cur = blankedScript[i]!;
        if (cur === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (cur === '[') inClass = true;
        else if (cur === ']') inClass = false;
        i += 1;
        if (!inClass && cur === '/') break;
        if (cur === '\n' || cur === '\r') break;
      }
      expectRegex = false;
      prevKind = 'value';
      pendingControlParen = false;
      continue;
    }
    if (isIdentStart(blankedScript.charCodeAt(i))) {
      const start = i;
      while (i < len && isIdentChar(blankedScript.charCodeAt(i))) i += 1;
      const word = blankedScript.slice(start, i);
      if (word === 'const') {
        let j = i;
        while (j < len && isWs(blankedScript.charCodeAt(j))) j += 1;
        if (
          blankedScript.startsWith('DATA', j) &&
          j + 4 < len &&
          !isIdentChar(blankedScript.charCodeAt(j + 4))
        ) {
          let k = j + 4;
          while (k < len && isWs(blankedScript.charCodeAt(k))) k += 1;
          if (k < len && blankedScript[k] === '=') {
            k += 1;
            while (k < len && isWs(blankedScript.charCodeAt(k))) k += 1;
            if (k < len && blankedScript[k] === '{') return k;
          }
        }
      }
      if (prevKind === 'dot') {
        expectRegex = false;
        pendingControlParen = false;
        prevKind = 'value';
      } else {
        expectRegex = regexKeywords.has(word);
        pendingControlParen = controlKeywords.has(word);
        prevKind = exprObjectKeywords.has(word)
          ? 'expr-op'
          : word === 'else' || word === 'do'
            ? 'stmt'
            : 'value';
      }
      continue;
    }
    if (ch === '=' && i + 1 < len && blankedScript[i + 1] === '>') {
      expectRegex = true;
      prevKind = 'arrow';
      pendingControlParen = false;
      i += 2;
      continue;
    }
    if (ch === '.' && i + 2 < len && blankedScript[i + 1] === '.' && blankedScript[i + 2] === '.') {
      expectRegex = true;
      prevKind = 'expr-op';
      pendingControlParen = false;
      i += 3;
      continue;
    }
    if ((ch === '+' || ch === '-') && i + 1 < len && blankedScript[i + 1] === ch) {
      const isPostfix: boolean = prevKind === 'value';
      expectRegex = !isPostfix;
      prevKind = isPostfix ? 'value' : 'expr-op';
      pendingControlParen = false;
      i += 2;
      continue;
    }
    if (ch === '(') {
      parenAfterControl.push(pendingControlParen);
      pendingControlParen = false;
      expectRegex = true;
      prevKind = 'expr-op';
    } else if (ch === ')') {
      const wasControl = parenAfterControl.pop() ?? false;
      pendingControlParen = false;
      expectRegex = wasControl;
      prevKind = wasControl ? 'control-close' : 'value';
    } else if (ch === '{') {
      const insideObject = braceKinds.length > 0 && braceKinds[braceKinds.length - 1] === 'object';
      const isObjectLiteral: boolean = prevKind === 'expr-op' || (prevKind === 'colon' && insideObject);
      braceKinds.push(isObjectLiteral ? 'object' : 'block');
      pendingControlParen = false;
      expectRegex = true;
      prevKind = isObjectLiteral ? 'expr-op' : 'stmt';
    } else if (ch === '}') {
      const closedKind = braceKinds.pop() ?? 'block';
      pendingControlParen = false;
      if (closedKind === 'template') {
        consumeTemplateSegment(i + 1);
        continue;
      }
      expectRegex = closedKind === 'block';
      prevKind = closedKind === 'block' ? 'stmt' : 'value';
    } else if (!isWs(blankedScript.charCodeAt(i))) {
      pendingControlParen = false;
      if (ch === ';') {
        expectRegex = true;
        prevKind = 'stmt';
      } else if (ch === ':') {
        expectRegex = true;
        prevKind = 'colon';
      } else if (ch === '.') {
        expectRegex = false;
        prevKind = 'dot';
      } else if ('=,[!&|?+-*%^~<>'.includes(ch)) {
        expectRegex = true;
        prevKind = 'expr-op';
      } else {
        expectRegex = false;
        prevKind = 'value';
      }
    }
    i += 1;
  }
  return -1;
}

/**
 * Finds the exact span of an active object-literal `"<propName>": "..."` entry while skipping
 * single-quoted, double-quoted, and nested template literals plus regex literals, so example
 * snippets inside strings or nested templates are never mistaken for live config.
 */
function findActiveJsonStringPropertyRange(
  blankedScript: string,
  propName: string,
): { start: number; end: number } | null {
  const len = blankedScript.length;
  const targetKey = JSON.stringify(propName);
  let i = 0;
  let expectRegex = true;
  let prevKind: 'stmt' | 'expr-op' | 'value' | 'control-close' | 'arrow' | 'colon' | 'dot' = 'stmt';
  let prevSigChar = '';
  let pendingControlParen = false;
  const parenAfterControl: boolean[] = [];
  const braceKinds: Array<'block' | 'object' | 'template'> = [];
  const isIdentStart = (c: number) =>
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
  const isIdentChar = (c: number) => isIdentStart(c) || (c >= 48 && c <= 57);
  const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
  const controlKeywords = new Set(['if', 'while', 'for', 'with']);
  const regexKeywords = new Set([
    'return',
    'case',
    'throw',
    'in',
    'of',
    'typeof',
    'void',
    'delete',
    'yield',
    'await',
    'else',
    'do',
  ]);
  const exprObjectKeywords = new Set([
    'return',
    'throw',
    'in',
    'of',
    'typeof',
    'void',
    'delete',
    'yield',
    'await',
  ]);

  const scanStringEnd = (startIdx: number, quote: string): number => {
    let p = startIdx + 1;
    while (p < len) {
      if (blankedScript[p] === '\\' && p + 1 < len) {
        p += 2;
        continue;
      }
      const cur = blankedScript[p]!;
      p += 1;
      if (cur === quote) return p;
    }
    return len;
  };

  const consumeTemplateSegment = (startIdx: number) => {
    let p = startIdx;
    while (p < len) {
      const c = blankedScript[p]!;
      if (c === '\\' && p + 1 < len) {
        p += 2;
        continue;
      }
      if (c === '$' && p + 1 < len && blankedScript[p + 1] === '{') {
        braceKinds.push('template');
        expectRegex = true;
        prevKind = 'expr-op';
        prevSigChar = '{';
        pendingControlParen = false;
        i = p + 2;
        return;
      }
      p += 1;
      if (c === '`') {
        expectRegex = false;
        prevKind = 'value';
        prevSigChar = '`';
        pendingControlParen = false;
        i = p;
        return;
      }
    }
    i = len;
  };

  while (i < len) {
    const ch = blankedScript[i]!;
    if (ch === '"' || ch === "'") {
      const strStart = i;
      const strEnd = scanStringEnd(i, ch);
      if (
        ch === '"' &&
        (prevSigChar === '{' || prevSigChar === ',') &&
        blankedScript.slice(strStart, strEnd) === targetKey
      ) {
        let p = strEnd;
        while (p < len && isWs(blankedScript.charCodeAt(p))) p += 1;
        if (p < len && blankedScript[p] === ':') {
          p += 1;
          while (p < len && isWs(blankedScript.charCodeAt(p))) p += 1;
          if (p < len && blankedScript[p] === '"') {
            const valEnd = scanStringEnd(p, '"');
            if (valEnd > p + 1 && blankedScript[valEnd - 1] === '"') {
              return { start: strStart, end: valEnd };
            }
          }
        }
      }
      i = strEnd;
      expectRegex = false;
      prevKind = 'value';
      prevSigChar = ch;
      pendingControlParen = false;
      continue;
    }
    if (ch === '`') {
      consumeTemplateSegment(i + 1);
      continue;
    }
    if (ch === '/' && expectRegex) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const cur = blankedScript[i]!;
        if (cur === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (cur === '[') inClass = true;
        else if (cur === ']') inClass = false;
        i += 1;
        if (!inClass && cur === '/') break;
        if (cur === '\n' || cur === '\r') break;
      }
      expectRegex = false;
      prevKind = 'value';
      prevSigChar = '/';
      pendingControlParen = false;
      continue;
    }
    if (isIdentStart(blankedScript.charCodeAt(i))) {
      const start = i;
      while (i < len && isIdentChar(blankedScript.charCodeAt(i))) i += 1;
      const word = blankedScript.slice(start, i);
      if (prevKind === 'dot') {
        expectRegex = false;
        pendingControlParen = false;
        prevKind = 'value';
      } else {
        expectRegex = regexKeywords.has(word);
        pendingControlParen = controlKeywords.has(word);
        prevKind = exprObjectKeywords.has(word)
          ? 'expr-op'
          : word === 'else' || word === 'do'
            ? 'stmt'
            : 'value';
      }
      prevSigChar = 'a';
      continue;
    }
    if (ch === '=' && i + 1 < len && blankedScript[i + 1] === '>') {
      expectRegex = true;
      prevKind = 'arrow';
      prevSigChar = '>';
      pendingControlParen = false;
      i += 2;
      continue;
    }
    if (ch === '.' && i + 2 < len && blankedScript[i + 1] === '.' && blankedScript[i + 2] === '.') {
      expectRegex = true;
      prevKind = 'expr-op';
      prevSigChar = '.';
      pendingControlParen = false;
      i += 3;
      continue;
    }
    if ((ch === '+' || ch === '-') && i + 1 < len && blankedScript[i + 1] === ch) {
      const isPostfix: boolean = prevKind === 'value';
      expectRegex = !isPostfix;
      prevKind = isPostfix ? 'value' : 'expr-op';
      prevSigChar = ch;
      pendingControlParen = false;
      i += 2;
      continue;
    }
    if (ch === '(') {
      parenAfterControl.push(pendingControlParen);
      pendingControlParen = false;
      expectRegex = true;
      prevKind = 'expr-op';
      prevSigChar = '(';
    } else if (ch === ')') {
      const wasControl = parenAfterControl.pop() ?? false;
      pendingControlParen = false;
      expectRegex = wasControl;
      prevKind = wasControl ? 'control-close' : 'value';
      prevSigChar = ')';
    } else if (ch === '{') {
      const insideObject = braceKinds.length > 0 && braceKinds[braceKinds.length - 1] === 'object';
      const isObjectLiteral: boolean = prevKind === 'expr-op' || (prevKind === 'colon' && insideObject);
      braceKinds.push(isObjectLiteral ? 'object' : 'block');
      pendingControlParen = false;
      expectRegex = true;
      prevKind = isObjectLiteral ? 'expr-op' : 'stmt';
      prevSigChar = '{';
    } else if (ch === '}') {
      const closedKind = braceKinds.pop() ?? 'block';
      pendingControlParen = false;
      if (closedKind === 'template') {
        consumeTemplateSegment(i + 1);
        continue;
      }
      expectRegex = closedKind === 'block';
      prevKind = closedKind === 'block' ? 'stmt' : 'value';
      prevSigChar = '}';
    } else if (!isWs(blankedScript.charCodeAt(i))) {
      pendingControlParen = false;
      prevSigChar = ch;
      if (ch === ';') {
        expectRegex = true;
        prevKind = 'stmt';
      } else if (ch === ':') {
        expectRegex = true;
        prevKind = 'colon';
      } else if (ch === '.') {
        expectRegex = false;
        prevKind = 'dot';
      } else if ('=,[!&|?+-*%^~<>'.includes(ch)) {
        expectRegex = true;
        prevKind = 'expr-op';
      } else {
        expectRegex = false;
        prevKind = 'value';
      }
    }
    i += 1;
  }
  return null;
}

/**
 * Safely patches `DATA.audioSrc` and/or `DATA.assets[key]` inside an Impulse player script without
 * disturbing any Impulse engine logic. Validates all requested file IDs upfront (including empty
 * strings), ignores commented-out `const DATA` / `"audioSrc"` entries, and fails loudly whenever
 * any requested media rewrite cannot be applied.
 */
function patchImpulseScriptMediaUrls(
  script: string,
  options: { audioFileId?: string; assetFileIds?: Record<string, string> },
): string {
  const safeAudioId =
    options.audioFileId !== undefined
      ? assertSafeFileId(options.audioFileId, 'audioFileId')
      : undefined;
  const validatedAssets: Array<[string, string]> = [];
  if (options.assetFileIds) {
    for (const [key, fid] of Object.entries(options.assetFileIds)) {
      const cleanKey = key.trim();
      if (!cleanKey) {
        throw new Error('Invalid assetFileIds key: asset key must be non-empty.');
      }
      validatedAssets.push([cleanKey, assertSafeFileId(fid, `assetFileIds.${cleanKey}`)]);
    }
  }
  if (!safeAudioId && validatedAssets.length === 0) {
    return script;
  }

  // Index-preserving comment blanking guarantees comments never hijack DATA or audioSrc rewrites.
  const blanked = stripJsCommentsPreservingStrings(script);

  // Prefer structured parse/patch of an active (non-commented) `const DATA = {...};` when present
  const jsonStart = findActiveConstDataObjectStart(blanked);
  if (jsonStart >= 0 && script[jsonStart] === '{') {
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let jsonEnd = -1;
    for (let i = jsonStart; i < script.length; i += 1) {
      const ch = script[i]!;
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          jsonEnd = i + 1;
          break;
        }
      }
    }

    if (jsonEnd > jsonStart) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(script.slice(jsonStart, jsonEnd));
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const dataObj = parsed as Record<string, unknown>;
        if (safeAudioId) {
          dataObj['audioSrc'] = `/api/files/${encodeURIComponent(safeAudioId)}/content`;
        }
        if (validatedAssets.length > 0) {
          const existingAssets =
            dataObj['assets'] &&
            typeof dataObj['assets'] === 'object' &&
            !Array.isArray(dataObj['assets'])
              ? { ...(dataObj['assets'] as Record<string, unknown>) }
              : {};
          for (const [key, safeId] of validatedAssets) {
            existingAssets[key] = `/api/files/${encodeURIComponent(safeId)}/content`;
          }
          dataObj['assets'] = existingAssets;
        }
        const serialized = JSON.stringify(dataObj).replace(/<\/script/gi, '<\\/script');
        return `${script.slice(0, jsonStart)}${serialized}${script.slice(jsonEnd)}`;
      }
    }
  }

  // Only fall back to targeted non-commented audioSrc replacement when no assetFileIds rewrite was requested.
  if (validatedAssets.length > 0) {
    throw new Error(
      'Unable to rewrite --asset-file-id mappings: Impulse embed script does not contain a parseable `const DATA = {...}` JSON payload. Pass `--asset-url key=/api/files/<id>/content` directly to `pharos impulse build` instead.',
    );
  }
  if (safeAudioId) {
    const targetUrl = `/api/files/${encodeURIComponent(safeAudioId)}/content`;
    const audioRange = findActiveJsonStringPropertyRange(blanked, 'audioSrc');
    if (!audioRange) {
      throw new Error(
        'Unable to rewrite --audio-file-id: Impulse embed script does not contain an active `"audioSrc": "..."` entry. Pass `--audio-src /api/files/<id>/content` directly to `pharos impulse build` instead.',
      );
    }
    return `${script.slice(0, audioRange.start)}"audioSrc":${JSON.stringify(targetUrl)}${script.slice(audioRange.end)}`;
  }
  return script;
}

const IMPULSE_VBADGE_SELECTOR_RE = /^\.[A-Za-z0-9_-]+-vbadge(?:\.[A-Za-z0-9_-]+)*$/i;

function normalizeImpulseEmbedCss(css: string): string {
  // Keep Impulse stage/caption styles intact while neutralizing standalone spaced-caps badge rules
  // (e.g. Impulse v1.4 `.imp*-vbadge`) that conflict with Pharos's sentence-case Swiss policy.
  // If a grouped rule mixes badge and non-badge selectors, split cleanly so non-badge styles stay untouched.
  return css
    .replace(/<\/style/gi, '<\\/style')
    .replace(/([^{}]+)\{([^{}]*)\}/g, (full, rawSelector: string, rawBody: string) => {
      if (rawSelector.trim().startsWith('@')) return full;
      const parts = rawSelector
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const badgeParts = parts.filter((p) => IMPULSE_VBADGE_SELECTOR_RE.test(p));
      if (badgeParts.length === 0) return full;
      const normalizedBody = rawBody
        .replace(/\bletter-spacing\s*:\s*[^;}]+/gi, 'letter-spacing:0')
        .replace(/\btext-transform\s*:\s*uppercase\b/gi, 'text-transform:none');
      const otherParts = parts.filter((p) => !IMPULSE_VBADGE_SELECTOR_RE.test(p));
      if (otherParts.length === 0) {
        return `${rawSelector}{${normalizedBody}}`;
      }
      return `${otherParts.join(', ')} {${rawBody}}\n${badgeParts.join(', ')} {${normalizedBody}}`;
    });
}

/**
 * Builds a version-agnostic Swiss Base Kit section fragment from an Impulse `pharos_embed.json`
 * bundle (`{ css, markup, script }`). Preserves all Impulse styles and behavior across versions
 * and annotates `data-pharos-impulse="1"`, `data-pharos-impulse-hash`, and optional `data-pharos-poster`
 * for Library thumbnails and structural revision diffs.
 */
export function buildImpulseEmbedFragment(
  embed: ImpulseEmbedBundle,
  options: BuildImpulseEmbedOptions = {},
): { css: string; sectionHtml: string; script: string; impulseHash: string; mountId?: string } {
  if (
    !embed ||
    typeof embed.css !== 'string' ||
    typeof embed.markup !== 'string' ||
    typeof embed.script !== 'string'
  ) {
    throw new Error(
      'Invalid Impulse pharos_embed.json: expected string fields "css", "markup", and "script".',
    );
  }
  const sectionTitle = (options.sectionTitle ?? 'Video Walkthrough').trim() || 'Video Walkthrough';
  const sectionNumber = options.sectionNumber ?? 1;
  const posterAttr =
    options.posterFileId !== undefined
      ? ` data-pharos-poster="/api/files/${encodeURIComponent(assertSafeFileId(options.posterFileId, 'posterFileId'))}/content"`
      : '';
  const posterMobileAttr =
    options.posterMobileFileId !== undefined
      ? ` data-pharos-poster-mobile="/api/files/${encodeURIComponent(assertSafeFileId(options.posterMobileFileId, 'posterMobileFileId'))}/content"`
      : '';
  const patchedScript = patchImpulseScriptMediaUrls(embed.script, {
    ...(options.audioFileId !== undefined ? { audioFileId: options.audioFileId } : {}),
    ...(options.assetFileIds !== undefined ? { assetFileIds: options.assetFileIds } : {}),
  });

  const safeCss = normalizeImpulseEmbedCss(embed.css);
  const safeScript = patchedScript.replace(/<\/script/gi, '<\\/script');
  const impulseHash = createHash('sha256')
    .update(safeCss)
    .update('\0')
    .update(embed.markup)
    .update('\0')
    .update(safeScript)
    .update('\0')
    .update(posterAttr)
    .update('\0')
    .update(posterMobileAttr)
    .digest('hex')
    .slice(0, 16);
  const mountId = resolveImpulseMountId(embed);
  const slotAttr =
    options.slot && SAFE_SLOT_RE.test(options.slot.trim())
      ? ` data-pharos-impulse-slot="${escapeHtml(options.slot.trim())}"`
      : '';
  const impulseHostAttrs = `data-pharos-impulse="1" data-pharos-impulse-hash="${impulseHash}"${slotAttr}${posterAttr}${posterMobileAttr}`;
  const sectionHtml = options.preserveHeadingOnlyNavigation
    ? [
        `<section class="sec">`,
        `  <h2>${escapeHtml(sectionTitle)}</h2>`,
        `  <div class="pharos-impulse-host" ${impulseHostAttrs}>`,
        embed.markup,
        `  </div>`,
        `</section>`,
      ].join('\n')
    : [
        `<section class="sec" data-section="${escapeHtml(sectionTitle)}" ${impulseHostAttrs}>`,
        `  <h2><span class="sec-num">${sectionNumber}</span>${escapeHtml(sectionTitle)}</h2>`,
        embed.markup,
        `</section>`,
      ].join('\n');

  return {
    css: safeCss,
    sectionHtml,
    script: safeScript,
    impulseHash,
    ...(mountId ? { mountId } : {}),
  };
}

function resolveImpulseMountId(embed: ImpulseEmbedBundle): string | null {
  if (typeof embed.mountId === 'string') {
    const trimmed = embed.mountId.trim();
    if (trimmed) {
      if (!SAFE_MOUNT_ID_RE.test(trimmed)) {
        throw new Error(
          `Invalid Impulse mountId "${trimmed}": expected 1–256 ASCII identifier characters (letters, digits, hyphens, underscores).`,
        );
      }
      return trimmed;
    }
  }
  const ids = collectLiveHtmlElementIds(embed.markup);
  for (const item of ids) {
    if (item.id.toLowerCase().endsWith('_wrap') && item.id.length > 5) {
      return item.id.slice(0, -5);
    }
  }
  return null;
}

function hasExactClassToken(classAttr: string | undefined, token: string): boolean {
  if (!classAttr) return false;
  const target = token.toLowerCase();
  return classAttr
    .split(/\s+/)
    .some((part) => part.trim().toLowerCase() === target);
}

function isTagNameCharCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 95 ||
    code === 58
  );
}

interface TextRange {
  start: number;
  end: number;
}

interface ManagedCssBlockMatch extends TextRange {
  slot: string;
}

interface ManagedHtmlBlockMatch extends TextRange {
  kind: 'section' | 'script';
  slot: string;
}

interface PlaceholderMarkerMatch extends TextRange {
  kind: 'styles' | 'section' | 'scripts';
  slot: string | null;
  insideStyle: boolean;
}

interface TemplateScanResult {
  managedCss: ManagedCssBlockMatch[];
  managedSections: ManagedHtmlBlockMatch[];
  managedScripts: ManagedHtmlBlockMatch[];
  placeholders: PlaceholderMarkerMatch[];
  liveIds: Array<{ id: string; start: number; end: number }>;
  dataSectionOffsets: number[];
  h2Offsets: number[];
  headCloseStart: number;
  bodyOpenEnd: number;
  bodyCloseStart: number;
  mainOpenEnd: number;
  kpisCloseEnd: number;
  leadCloseEnd: number;
  h1CloseEnd: number;
}

function collectLiveHtmlElementIds(html: string): Array<{ id: string; start: number; end: number }> {
  const ids: Array<{ id: string; start: number; end: number }> = [];
  const len = html.length;
  let i = 0;
  let inertTag: string | null = null;
  let inertDepth = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (lt + 1 < len && html.charCodeAt(lt + 1) === 47 /* '/' */) {
      let k = lt + 2;
      while (k < len && isTagNameCharCode(html.charCodeAt(k))) k++;
      const closeName = html.slice(lt + 2, k).toLowerCase();
      const gt = html.indexOf('>', k);
      i = gt === -1 ? len : gt + 1;
      if (inertDepth > 0 && closeName === inertTag) {
        inertDepth--;
        if (inertDepth === 0) inertTag = null;
      }
      continue;
    }
    if (lt + 1 < len) {
      const nextCh = html.charCodeAt(lt + 1);
      if (nextCh === 33 || nextCh === 63) {
        const gt = html.indexOf('>', lt + 2);
        i = gt === -1 ? len : gt + 1;
        continue;
      }
    }
    const open = parseOpenTag(html, lt);
    if (!open) {
      i = lt + 1;
      continue;
    }
    i = open.endIndex;
    const isVoid = open.selfClosing || MERGE_VOID_TAGS.has(open.tagName);
    if (open.tagName === 'script' || open.tagName === 'style') {
      if (!open.selfClosing) {
        i = findRawTextClose(html, i, open.tagName).closeEnd;
      }
      continue;
    }
    if (inertDepth > 0) {
      if (!isVoid && open.tagName === inertTag) inertDepth++;
      continue;
    }
    if (MERGE_INERT_TAGS.has(open.tagName)) {
      if (!isVoid) {
        inertTag = open.tagName;
        inertDepth = 1;
      }
      continue;
    }
    const idVal = open.attrs.get('id')?.trim();
    if (idVal) {
      ids.push({ id: idVal, start: lt, end: open.endIndex });
    }
  }
  return ids;
}

/**
 * Context-aware HTML/CSS/JS scanner for `pharos impulse embed --into`.
 * Recognizes managed CSS regions only inside `<style>`, rejects script placeholders inside
 * `<script>`, ignores inert `<template>`/`<pre>`/`<code>`/`<textarea>` and script string literals,
 * validates strict start/end pairing, and collects layout anchors & real HTML IDs.
 */
function scanReportTemplateHtml(html: string): TemplateScanResult {
  const managedCss: ManagedCssBlockMatch[] = [];
  const managedSections: ManagedHtmlBlockMatch[] = [];
  const managedScripts: ManagedHtmlBlockMatch[] = [];
  const placeholders: PlaceholderMarkerMatch[] = [];
  const liveIds: Array<{ id: string; start: number; end: number }> = [];
  const dataSectionOffsets: number[] = [];
  const h2Offsets: number[] = [];

  let headCloseStart = -1;
  let bodyOpenEnd = -1;
  let bodyCloseStart = -1;
  let mainOpenEnd = -1;
  let kpisCloseEnd = -1;
  let leadCloseEnd = -1;
  let h1CloseEnd = -1;

  const openSectionStarts = new Map<string, number>();
  const openScriptStarts = new Map<string, number>();

  let headDepth = 0;
  let navDepth = 0;
  let inertTag: string | null = null;
  let inertDepth = 0;
  let trackingKpis: { tagName: string; depth: number } | null = null;
  let trackingLeadDepth = 0;
  let trackingH1Depth = 0;

  const scanStyleBody = (body: string, bodyOffset: number) => {
    const cssTokenRe =
      /\/\*\s*pharos:impulse-styles:(start|end):([A-Za-z0-9_-]+)\s*\*\/|<!--\s*pharos:impulse-styles(?:\s+([A-Za-z0-9_-]+))?\s*-->/gi;
    const openCssStarts = new Map<string, number>();
    let m: RegExpExecArray | null;
    while ((m = cssTokenRe.exec(body)) !== null) {
      const absStart = bodyOffset + m.index;
      const absEnd = absStart + m[0].length;
      if (m[1]) {
        const edge = m[1].toLowerCase();
        const slotName = m[2]!;
        if (edge === 'start') {
          if (openCssStarts.has(slotName)) {
            throw new Error(
              `Malformed Impulse template: nested or duplicate managed style start marker for slot "${slotName}".`,
            );
          }
          openCssStarts.set(slotName, absStart);
        } else {
          const startedAt = openCssStarts.get(slotName);
          if (startedAt === undefined) {
            throw new Error(
              `Malformed Impulse template: unmatched managed style end marker for slot "${slotName}".`,
            );
          }
          openCssStarts.delete(slotName);
          managedCss.push({ slot: slotName, start: startedAt, end: absEnd });
        }
      } else {
        placeholders.push({
          kind: 'styles',
          slot: m[3] ?? null,
          insideStyle: true,
          start: absStart,
          end: absEnd,
        });
      }
    }
    if (openCssStarts.size > 0) {
      const firstUnclosed = [...openCssStarts.keys()][0]!;
      throw new Error(
        `Malformed Impulse template: unclosed managed style start marker for slot "${firstUnclosed}".`,
      );
    }
  };

  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      const endIdx = html.indexOf('-->', lt + 4);
      const commentEnd = endIdx === -1 ? len : endIdx + 3;
      if (inertDepth === 0) {
        const commentRaw = html.slice(lt, commentEnd);
        const managedMatch =
          /^<!--\s*pharos:(impulse|impulse-scripts):(start|end):([A-Za-z0-9_-]+)\s*-->$/i.exec(
            commentRaw,
          );
        if (managedMatch) {
          const kind = managedMatch[1]!.toLowerCase() === 'impulse' ? 'section' : 'script';
          const edge = managedMatch[2]!.toLowerCase();
          const slotName = managedMatch[3]!;
          const map = kind === 'section' ? openSectionStarts : openScriptStarts;
          const outList = kind === 'section' ? managedSections : managedScripts;
          if (edge === 'start') {
            if (map.has(slotName)) {
              throw new Error(
                `Malformed Impulse template: nested or duplicate managed ${kind} start marker for slot "${slotName}".`,
              );
            }
            map.set(slotName, lt);
          } else {
            const startedAt = map.get(slotName);
            if (startedAt === undefined) {
              throw new Error(
                `Malformed Impulse template: unmatched managed ${kind} end marker for slot "${slotName}".`,
              );
            }
            map.delete(slotName);
            outList.push({ kind, slot: slotName, start: startedAt, end: commentEnd });
          }
        } else {
          const placeholderMatch =
            /^<!--\s*pharos:(impulse-styles|impulse-scripts|impulse)(?:\s+([A-Za-z0-9_-]+))?\s*-->$/i.exec(
              commentRaw,
            );
          if (placeholderMatch) {
            const rawKind = placeholderMatch[1]!.toLowerCase();
            const kind: PlaceholderMarkerMatch['kind'] =
              rawKind === 'impulse-styles'
                ? 'styles'
                : rawKind === 'impulse-scripts'
                  ? 'scripts'
                  : 'section';
            placeholders.push({
              kind,
              slot: placeholderMatch[2] ?? null,
              insideStyle: false,
              start: lt,
              end: commentEnd,
            });
          }
        }
      }
      i = commentEnd;
      continue;
    }

    // Closing tag
    if (lt + 1 < len && html.charCodeAt(lt + 1) === 47 /* '/' */) {
      let k = lt + 2;
      while (k < len && isTagNameCharCode(html.charCodeAt(k))) k++;
      const closeName = html.slice(lt + 2, k).toLowerCase();
      const gt = html.indexOf('>', k);
      const closeEnd = gt === -1 ? len : gt + 1;
      i = closeEnd;

      if (inertDepth > 0) {
        if (closeName === inertTag) {
          inertDepth--;
          if (inertDepth === 0) inertTag = null;
        }
        continue;
      }
      if (closeName === 'head') {
        if (headDepth > 0) headDepth--;
        if (headCloseStart === -1) headCloseStart = lt;
        continue;
      }
      if (closeName === 'body') {
        bodyCloseStart = lt;
        continue;
      }
      if (closeName === 'nav' && navDepth > 0) {
        navDepth--;
        continue;
      }
      if (trackingKpis && closeName === trackingKpis.tagName) {
        trackingKpis.depth--;
        if (trackingKpis.depth <= 0) {
          kpisCloseEnd = closeEnd;
          trackingKpis = null;
        }
      }
      if (trackingLeadDepth > 0 && closeName === 'p') {
        trackingLeadDepth--;
        if (trackingLeadDepth === 0 && leadCloseEnd === -1) leadCloseEnd = closeEnd;
      }
      if (trackingH1Depth > 0 && closeName === 'h1') {
        trackingH1Depth--;
        if (trackingH1Depth === 0 && h1CloseEnd === -1) h1CloseEnd = closeEnd;
      }
      continue;
    }

    // Declaration / PI
    if (lt + 1 < len) {
      const nextCh = html.charCodeAt(lt + 1);
      if (nextCh === 33 || nextCh === 63) {
        const gt = html.indexOf('>', lt + 2);
        i = gt === -1 ? len : gt + 1;
        continue;
      }
    }

    const open = parseOpenTag(html, lt);
    if (!open) {
      i = lt + 1;
      continue;
    }
    i = open.endIndex;
    const isVoid = open.selfClosing || MERGE_VOID_TAGS.has(open.tagName);

    if (open.tagName === 'style') {
      if (!open.selfClosing) {
        const closed = findRawTextClose(html, i, 'style');
        if (inertDepth === 0) {
          scanStyleBody(html.slice(i, closed.contentEnd), i);
        }
        i = closed.closeEnd;
      }
      continue;
    }

    if (open.tagName === 'script') {
      if (!open.selfClosing) {
        const closed = findRawTextClose(html, i, 'script');
        if (inertDepth === 0) {
          const scriptBody = html.slice(i, closed.contentEnd);
          // Reject explicit HTML script-placeholder comment placed inside an existing <script> tag
          if (/^\s*<!--\s*pharos:impulse-scripts(?:\s+[A-Za-z0-9_-]+)?\s*-->\s*$/im.test(scriptBody)) {
            throw new Error(
              'Invalid Impulse script marker placement: place <!-- pharos:impulse-scripts --> outside <script> tags (for example right before </body>), not inside an existing <script> element.',
            );
          }
        }
        i = closed.closeEnd;
      }
      continue;
    }

    if (inertDepth > 0) {
      if (!isVoid && open.tagName === inertTag) inertDepth++;
      continue;
    }

    if (MERGE_INERT_TAGS.has(open.tagName)) {
      if (!isVoid) {
        inertTag = open.tagName;
        inertDepth = 1;
      }
      continue;
    }

    const idVal = open.attrs.get('id')?.trim();
    if (idVal) {
      liveIds.push({ id: idVal, start: lt, end: open.endIndex });
    }

    if (open.tagName === 'head') {
      if (!isVoid) headDepth++;
      continue;
    }
    if (headDepth > 0) continue;

    if (open.tagName === 'nav') {
      if (!isVoid) navDepth++;
      continue;
    }
    if (navDepth > 0) continue;

    if (open.tagName === 'body' && bodyOpenEnd === -1) {
      bodyOpenEnd = open.endIndex;
    }
    if (open.tagName === 'main' && mainOpenEnd === -1) {
      mainOpenEnd = open.endIndex;
    }

    if (open.attrs.has('data-section') && (open.attrs.get('data-section') ?? '').trim()) {
      dataSectionOffsets.push(lt);
    }
    if (open.tagName === 'h2' && !isVoid) {
      h2Offsets.push(lt);
    }

    if (trackingKpis && !isVoid && open.tagName === trackingKpis.tagName) {
      trackingKpis.depth++;
    } else if (
      !trackingKpis &&
      kpisCloseEnd === -1 &&
      !isVoid &&
      hasExactClassToken(open.attrs.get('class'), 'kpis')
    ) {
      trackingKpis = { tagName: open.tagName, depth: 1 };
    }

    if (trackingLeadDepth > 0 && open.tagName === 'p' && !isVoid) {
      trackingLeadDepth++;
    } else if (
      trackingLeadDepth === 0 &&
      leadCloseEnd === -1 &&
      open.tagName === 'p' &&
      !isVoid &&
      hasExactClassToken(open.attrs.get('class'), 'lead')
    ) {
      trackingLeadDepth = 1;
    }

    if (trackingH1Depth > 0 && open.tagName === 'h1' && !isVoid) {
      trackingH1Depth++;
    } else if (trackingH1Depth === 0 && h1CloseEnd === -1 && open.tagName === 'h1' && !isVoid) {
      trackingH1Depth = 1;
    }
  }

  if (openSectionStarts.size > 0) {
    const first = [...openSectionStarts.keys()][0]!;
    throw new Error(
      `Malformed Impulse template: unclosed managed section start marker for slot "${first}".`,
    );
  }
  if (openScriptStarts.size > 0) {
    const first = [...openScriptStarts.keys()][0]!;
    throw new Error(
      `Malformed Impulse template: unclosed managed script start marker for slot "${first}".`,
    );
  }

  return {
    managedCss,
    managedSections,
    managedScripts,
    placeholders,
    liveIds,
    dataSectionOffsets,
    h2Offsets,
    headCloseStart,
    bodyOpenEnd,
    bodyCloseStart,
    mainOpenEnd,
    kpisCloseEnd,
    leadCloseEnd,
    h1CloseEnd,
  };
}

function isOffsetInsideAnyRange(offset: number, ranges: readonly TextRange[]): boolean {
  return ranges.some((r) => offset >= r.start && offset < r.end);
}

function applyNonOverlappingEdits(
  source: string,
  edits: ReadonlyArray<{ start: number; end: number; text: string }>,
): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (cur.start < prev.end) {
      throw new Error(
        'Malformed Impulse template: overlapping managed regions or placeholder markers detected.',
      );
    }
  }
  let out = source;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const e = sorted[i]!;
    // Slice concatenation guarantees `$` tokens in JS/CSS are never interpolated.
    out = `${out.slice(0, e.start)}${e.text}${out.slice(e.end)}`;
  }
  return out;
}

/**
 * Deterministically merges an Impulse `pharos_embed.json` bundle into an existing Swiss Base Kit
 * report template on disk, supporting explicit slot markers (`<!-- pharos:impulse ... -->`,
 * `<!-- pharos:impulse-styles -->`, `<!-- pharos:impulse-scripts -->`), idempotent re-runs,
 * context-aware parsing, duplicate element-ID detection, heading-only navigation preservation,
 * and full local HTML/CSP + exact raw-byte validation.
 */
export function mergeImpulseEmbedIntoReportHtml(
  templateHtml: string,
  embed: ImpulseEmbedBundle,
  options: MergeImpulseIntoReportOptions = {},
): MergedImpulseReportResult {
  const slot = (options.slot ?? 'walkthrough').trim();
  if (!SAFE_SLOT_RE.test(slot)) {
    throw new Error(
      `Invalid --slot "${slot}": expected 1–40 letters, digits, hyphens, or underscores.`,
    );
  }

  const scan = scanReportTemplateHtml(templateHtml);
  const slotLower = slot.toLowerCase();

  const slotCssMatches = scan.managedCss.filter((m) => m.slot.toLowerCase() === slotLower);
  const slotSectionMatches = scan.managedSections.filter((m) => m.slot.toLowerCase() === slotLower);
  const slotScriptMatches = scan.managedScripts.filter((m) => m.slot.toLowerCase() === slotLower);

  if (slotCssMatches.length > 1) {
    throw new Error(
      `Ambiguous Impulse merge target: found ${slotCssMatches.length} managed style regions for slot "${slot}".`,
    );
  }
  if (slotSectionMatches.length > 1) {
    throw new Error(
      `Ambiguous Impulse merge target: found ${slotSectionMatches.length} managed section regions for slot "${slot}".`,
    );
  }
  if (slotScriptMatches.length > 1) {
    throw new Error(
      `Ambiguous Impulse merge target: found ${slotScriptMatches.length} managed script regions for slot "${slot}".`,
    );
  }

  const ownSectionRanges: TextRange[] = slotSectionMatches.map(({ start, end }) => ({ start, end }));

  // Preserve heading-only navigation when template has <h2> headings and zero `data-section` outside this slot.
  const hasExternalDataSection = scan.dataSectionOffsets.some(
    (off) => !isOffsetInsideAnyRange(off, ownSectionRanges),
  );
  const hasExternalH2 = scan.h2Offsets.some(
    (off) => !isOffsetInsideAnyRange(off, ownSectionRanges),
  );
  const preserveHeadingOnlyNavigation = !hasExternalDataSection && hasExternalH2;

  const fragment = buildImpulseEmbedFragment(embed, {
    ...options,
    slot,
    preserveHeadingOnlyNavigation,
  });
  const mountId = fragment.mountId ?? null;

  // Check ALL generated player HTML `id` attributes against real HTML IDs outside this slot's managed section.
  const bundleElementIds = collectLiveHtmlElementIds(embed.markup).map((e) => e.id);
  const existingIdsOutsideSlot = new Set(
    scan.liveIds
      .filter((entry) => !isOffsetInsideAnyRange(entry.start, ownSectionRanges))
      .map((entry) => entry.id.toLowerCase()),
  );
  for (const playerId of bundleElementIds) {
    if (existingIdsOutsideSlot.has(playerId.toLowerCase())) {
      const label = mountId ? `mount ID "${mountId}" (element id="${playerId}")` : `element id="${playerId}"`;
      throw new Error(
        `Duplicate Impulse player ${label} detected in template HTML. Rebuild the additional player with a unique mount ID before embedding multiple players in one report.`,
      );
    }
  }

  const edits: Array<{ start: number; end: number; text: string }> = [];

  // 1. Styles edit
  const managedStyleBlock = `/* pharos:impulse-styles:start:${slot} */\n${fragment.css}\n/* pharos:impulse-styles:end:${slot} */`;
  if (slotCssMatches.length === 1) {
    const hit = slotCssMatches[0]!;
    edits.push({ start: hit.start, end: hit.end, text: managedStyleBlock });
  } else {
    const stylePlaceholders = scan.placeholders.filter(
      (p) =>
        p.kind === 'styles' &&
        (p.slot !== null
          ? p.slot.toLowerCase() === slotLower
          : slotLower === 'walkthrough'),
    );
    if (stylePlaceholders.length > 1) {
      throw new Error(
        `Ambiguous Impulse merge target: found ${stylePlaceholders.length} style markers for slot "${slot}".`,
      );
    }
    if (stylePlaceholders.length === 1) {
      const hit = stylePlaceholders[0]!;
      edits.push({
        start: hit.start,
        end: hit.end,
        text: hit.insideStyle ? managedStyleBlock : `<style>\n${managedStyleBlock}\n</style>`,
      });
    } else if (scan.headCloseStart >= 0) {
      // Always insert a dedicated unrestricted <style> before </head> so we never inject into <style media="print">.
      edits.push({
        start: scan.headCloseStart,
        end: scan.headCloseStart,
        text: `  <style>\n${managedStyleBlock}\n  </style>\n`,
      });
    } else {
      edits.push({
        start: 0,
        end: 0,
        text: `<style>\n${managedStyleBlock}\n</style>\n`,
      });
    }
  }

  // 2. Section markup edit
  const managedSectionBlock = `<!-- pharos:impulse:start:${slot} -->\n${fragment.sectionHtml}\n<!-- pharos:impulse:end:${slot} -->`;
  if (slotSectionMatches.length === 1) {
    const hit = slotSectionMatches[0]!;
    edits.push({ start: hit.start, end: hit.end, text: managedSectionBlock });
  } else {
    const sectionPlaceholders = scan.placeholders.filter(
      (p) =>
        p.kind === 'section' &&
        (p.slot !== null
          ? p.slot.toLowerCase() === slotLower
          : slotLower === 'walkthrough'),
    );
    if (sectionPlaceholders.length > 1) {
      throw new Error(
        `Ambiguous Impulse merge target: found ${sectionPlaceholders.length} section markers for slot "${slot}".`,
      );
    }
    if (sectionPlaceholders.length === 1) {
      const hit = sectionPlaceholders[0]!;
      edits.push({ start: hit.start, end: hit.end, text: managedSectionBlock });
    } else {
      const hasAnySectionPlaceholder = scan.placeholders.some((p) => p.kind === 'section');
      if (options.explicitSlot || hasAnySectionPlaceholder) {
        throw new Error(
          `Missing Impulse section marker "<!-- pharos:impulse ${slot} -->" in template HTML.`,
        );
      }
      const insertAt =
        scan.kpisCloseEnd >= 0
          ? scan.kpisCloseEnd
          : scan.leadCloseEnd >= 0
            ? scan.leadCloseEnd
            : scan.h1CloseEnd >= 0
              ? scan.h1CloseEnd
              : scan.mainOpenEnd >= 0
                ? scan.mainOpenEnd
                : scan.bodyOpenEnd >= 0
                  ? scan.bodyOpenEnd
                  : 0;
      edits.push({
        start: insertAt,
        end: insertAt,
        text: `\n${managedSectionBlock}\n`,
      });
    }
  }

  // 3. Script edit
  const managedScriptBlock = `<!-- pharos:impulse-scripts:start:${slot} -->\n<script>\n${fragment.script}\n</script>\n<!-- pharos:impulse-scripts:end:${slot} -->`;
  if (slotScriptMatches.length === 1) {
    const hit = slotScriptMatches[0]!;
    edits.push({ start: hit.start, end: hit.end, text: managedScriptBlock });
  } else {
    const scriptPlaceholders = scan.placeholders.filter(
      (p) =>
        p.kind === 'scripts' &&
        (p.slot !== null
          ? p.slot.toLowerCase() === slotLower
          : slotLower === 'walkthrough'),
    );
    if (scriptPlaceholders.length > 1) {
      throw new Error(
        `Ambiguous Impulse merge target: found ${scriptPlaceholders.length} script markers for slot "${slot}".`,
      );
    }
    if (scriptPlaceholders.length === 1) {
      const hit = scriptPlaceholders[0]!;
      edits.push({ start: hit.start, end: hit.end, text: managedScriptBlock });
    } else if (scan.bodyCloseStart >= 0) {
      edits.push({
        start: scan.bodyCloseStart,
        end: scan.bodyCloseStart,
        text: `\n${managedScriptBlock}\n`,
      });
    } else {
      edits.push({
        start: templateHtml.length,
        end: templateHtml.length,
        text: `\n${managedScriptBlock}\n`,
      });
    }
  }

  const out = applyNonOverlappingEdits(templateHtml, edits);

  // Enforce exact raw UTF-8 byte budget matching staged upload cap (not just trimmed bytes)
  const bytes = Buffer.from(out, 'utf8');
  if (bytes.length > MAX_REPORT_HTML_BYTES) {
    throw new Error(
      `Merged report HTML is ${bytes.length.toLocaleString('en-US')} bytes, exceeding the ${MAX_REPORT_HTML_BYTES.toLocaleString('en-US')}-byte limit.`,
    );
  }

  // Local safety & declarative kit validation before writing output
  const htmlValidation = validateVisualReportHtml(out);
  if (!htmlValidation.ok) {
    throw new Error(`Merged report failed HTML validation: ${htmlValidation.errors.join(' ')}`);
  }
  const diagramValidation = validateReportDiagrams(out);
  if (!diagramValidation.ok) {
    throw new Error(
      `Merged report failed declarative diagram validation: ${diagramValidation.errors.join(' ')}`,
    );
  }
  const chartValidation = validateReportCharts(out);
  if (!chartValidation.ok) {
    throw new Error(
      `Merged report failed declarative chart validation: ${chartValidation.errors.join(' ')}`,
    );
  }
  const motionValidation = validateReportMotions(out);
  if (!motionValidation.ok) {
    throw new Error(
      `Merged report failed declarative motion validation: ${motionValidation.errors.join(' ')}`,
    );
  }

  return {
    html: out,
    byteLength: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    slot,
    mountId,
    impulseHash: fragment.impulseHash,
  };
}

/**
 * Wraps an Impulse `pharos_embed.json` bundle in a complete, 0-warning Swiss Base Kit HTML report
 * ready for `pharos:publish_document`.
 */
export function wrapImpulseEmbedAsReport(
  embed: ImpulseEmbedBundle,
  options: WrapImpulseReportOptions,
): string {
  const { css, sectionHtml, script } = buildImpulseEmbedFragment(embed, options);
  const lead =
    options.lead?.trim() ||
    'Interactive multi-aspect narrated walkthrough compiled by Impulse and embedded inside Pharos.';
  const honestyBlock = options.honestyNote?.trim()
    ? `\n  <div class="honesty"><strong>Notes:</strong> ${escapeHtml(options.honestyNote.trim())}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(options.title)}</title>
  <style>
${css}
  </style>
</head>
<body>
<main class="page pharos-editorial">
  <h1>${escapeHtml(options.title)}</h1>
  <p class="lead">${escapeHtml(lead)}</p>
${sectionHtml}${honestyBlock}
</main>
<script>
${script}
</script>
</body>
</html>
`;
}

export function detectImpulseThumbnails(dirOrFile: string): DetectedImpulseThumbnails {
  const resolved = resolve(dirOrFile);
  let baseDir: string;
  try {
    const st = statSync(resolved);
    if (st.isDirectory()) baseDir = resolved;
    else if (st.isFile()) baseDir = dirname(resolved);
    else return { desktop16x9: null, mobile9x16: null };
  } catch {
    return { desktop16x9: null, mobile9x16: null };
  }
  const desktopPath = join(baseDir, 'thumbnail_16x9.jpg');
  const mobilePath = join(baseDir, 'thumbnail_9x16.jpg');
  const isRegularFile = (p: string): boolean => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  return {
    desktop16x9: isRegularFile(desktopPath) ? desktopPath : null,
    mobile9x16: isRegularFile(mobilePath) ? mobilePath : null,
  };
}

export function loadImpulseEmbedBundle(dirOrFile: string): ImpulseEmbedBundle {
  const resolved = resolve(dirOrFile);
  const filePath =
    existsSync(resolved) && statSync(resolved).isDirectory()
      ? join(resolved, 'pharos_embed.json')
      : resolved;
  if (!existsSync(filePath)) {
    throw new Error(`Impulse embed bundle not found at ${filePath}.`);
  }
  const parsed = readJsonFileSafe(filePath);
  if (
    !parsed ||
    typeof parsed['css'] !== 'string' ||
    typeof parsed['markup'] !== 'string' ||
    typeof parsed['script'] !== 'string'
  ) {
    throw new Error(
      `Invalid Impulse pharos_embed.json at ${filePath}: expected string fields "css", "markup", and "script".`,
    );
  }
  return parsed as ImpulseEmbedBundle;
}

export interface RunImpulseCliOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  userHome?: string;
  pharosRoot?: string;
  capturePassthroughOutput?: boolean;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

function parseImpulseFlag(
  args: readonly string[],
  flag: string,
): { value: string | undefined; rest: string[] } {
  const rest: string[] = [];
  let value: string | undefined;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!;
    if (afterDoubleDash) {
      rest.push(tok);
      continue;
    }
    if (tok === '--') {
      afterDoubleDash = true;
      rest.push(tok);
      continue;
    }
    if (tok === flag) {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error(`Missing value for ${flag}.`);
      }
      value = next;
      i += 1;
      continue;
    }
    if (tok.startsWith(`${flag}=`)) {
      const inline = tok.slice(flag.length + 1);
      if (!inline.trim()) throw new Error(`Missing value for ${flag}.`);
      value = inline;
      continue;
    }
    rest.push(tok);
  }
  return { value, rest };
}

function formatImpulseHelp(install: ImpulseInstallation): string {
  const detectedLine = install.rootDir
    ? `Live Impulse detected: ${install.packageName} ${install.version ? `v${install.version}` : '(local)'} via ${install.source} (${install.rootDir})`
    : `No local Impulse checkout detected; commands will invoke ${install.command} ${install.prefixArgs.join(' ')}`;

  return [
    'Pharos Impulse Bridge — version-following integration for Impulse video explainers',
    detectedLine,
    '',
    'Usage:',
    '  pharos impulse status [--impulse-dir <dir>]         Show resolved Impulse version, paths, and skill links',
    '  pharos impulse sync-skill [options]                 Live-link impulse-pharos-video skill for local agents',
    '  pharos impulse embed --dir <out> [options]          Wrap pharos_embed.json in a Swiss Base Kit report/section',
    '  pharos impulse <cmd> [impulse args...]              Forward any command verbatim to live Impulse CLI',
    '                                                      (e.g. doctor, formats, build, render, or future v1.4+ commands)',
    '',
    'Sync-skill options:',
    '  --impulse-dir <path>    Override Impulse repo/package path (or set PHAROS_IMPULSE_DIR)',
    '  --agent <list>          antigravity, claude, codex, cursor (default: auto-detect)',
    '  --mode <link|copy>      Symlink live skill (default on POSIX) or copy',
    '  --dry-run               Show planned changes without modifying files',
    '  --uninstall             Remove Pharos-managed Impulse skill links/copies',
    '',
    'Embed options:',
    '  --dir <path>                 Impulse output directory containing pharos_embed.json (or file path)',
    '  --into <template.html>       Merge directly into an existing report HTML template (requires --out; prints compact JSON)',
    '  --slot <name>                Slot name when using --into (default: "walkthrough"; supports deterministic re-runs)',
    '  --title <text>               Emit a standalone Swiss Base Kit report with this <h1> title (cannot combine with --into)',
    '  --lead <text>                Optional 1-sentence lead under <h1> (with --title)',
    '  --section <text>             Section title (default: "Video Walkthrough")',
    '  --poster-file-id <id>        Attach 16:9 data-pharos-poster="/api/files/<id>/content" (cover & Library)',
    '  --poster-mobile-file-id <id> Attach 9:16 data-pharos-poster-mobile="/api/files/<id>/content" (mobile cover)',
    '  --audio-file-id <id>         Rewrite DATA.audioSrc to /api/files/<id>/content',
    '  --asset-file-id <k=id>       Rewrite DATA.assets[k] to /api/files/<id>/content (repeatable)',
    '  --out <file.html>            Write output to a file instead of stdout (required with --into)',
  ].join('\n');
}

export function runImpulseCli(
  rawArgs: readonly string[],
  io: RunImpulseCliOptions,
): number {
  const { value: impulseDir, rest } = parseImpulseFlag(rawArgs, '--impulse-dir');
  const sub = rest[0] ?? 'help';
  const subArgs = rest.slice(1);

  if (sub === 'help' || sub === '--help' || sub === '-h') {
    const install = resolveImpulseInstallation({
      ...(impulseDir !== undefined ? { impulseDir } : {}),
      ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      ...(io.env !== undefined ? { env: io.env } : {}),
      ...(io.pharosRoot !== undefined ? { pharosRoot: io.pharosRoot } : {}),
    });
    io.stdout(formatImpulseHelp(install));
    return 0;
  }

  if (sub === 'status') {
    const install = resolveImpulseInstallation({
      ...(impulseDir !== undefined ? { impulseDir } : {}),
      ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      ...(io.env !== undefined ? { env: io.env } : {}),
      ...(io.pharosRoot !== undefined ? { pharosRoot: io.pharosRoot } : {}),
    });
    const skillLinks = inspectLinkedImpulseSkills(io.userHome ?? homedir(), install.skillDir);
    io.stdout(
      JSON.stringify(
        {
          packageName: install.packageName,
          version: install.version,
          source: install.source,
          rootDir: install.rootDir,
          binPath: install.binPath,
          skillDir: install.skillDir,
          command: install.command,
          prefixArgs: install.prefixArgs,
          skillLinks,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (sub === 'sync-skill') {
    let mode: 'link' | 'copy' | undefined;
    let dryRun = false;
    let uninstall = false;
    let agents: ImpulseSkillClient[] | undefined;

    for (let i = 0; i < subArgs.length; i += 1) {
      const tok = subArgs[i]!;
      if (tok === '--dry-run') {
        dryRun = true;
      } else if (tok === '--uninstall') {
        uninstall = true;
      } else if (tok === '--mode' || tok.startsWith('--mode=')) {
        const val = tok === '--mode' ? subArgs[++i] : tok.slice('--mode='.length);
        if (val !== 'link' && val !== 'copy') {
          throw new Error(`Invalid --mode "${val ?? ''}": expected "link" or "copy".`);
        }
        mode = val;
      } else if (tok === '--agent' || tok.startsWith('--agent=')) {
        const val = tok === '--agent' ? subArgs[++i] : tok.slice('--agent='.length);
        if (!val) throw new Error('Missing value for --agent.');
        const parts = val
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        const parsed: ImpulseSkillClient[] = [];
        for (const p of parts) {
          if (p === 'all') {
            parsed.push('antigravity', 'claude', 'codex', 'cursor');
          } else if (p === 'antigravity' || p === 'claude' || p === 'codex' || p === 'cursor') {
            parsed.push(p);
          } else {
            throw new Error(`Unknown agent "${p}". Expected antigravity, claude, codex, cursor, or all.`);
          }
        }
        agents = [...new Set(parsed)];
      } else {
        throw new Error(`Unknown option "${tok}" for "pharos impulse sync-skill".`);
      }
    }

    const res = syncImpulseSkill({
      ...(impulseDir !== undefined ? { impulseDir } : {}),
      ...(agents !== undefined ? { agents } : {}),
      ...(mode !== undefined ? { mode } : {}),
      dryRun,
      uninstall,
      ...(io.userHome !== undefined ? { userHome: io.userHome } : {}),
      ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      ...(io.env !== undefined ? { env: io.env } : {}),
      ...(io.pharosRoot !== undefined ? { pharosRoot: io.pharosRoot } : {}),
    });

    io.stdout(
      `Pharos Impulse Skill ${uninstall ? 'Uninstall' : 'Sync'}${dryRun ? ' (dry run)' : ''} (${res.installation.packageName}${res.installation.version ? ` v${res.installation.version}` : ''})`,
    );
    if (res.actions.length === 0) {
      io.stdout('  No agent skill directories detected (~/.agents, ~/.gemini, ~/.codex, ~/.claude). Pass --agent to specify explicitly.');
    } else {
      for (const act of res.actions) {
        io.stdout(`  [${act.action}] (${act.client}) ${act.path} — ${act.detail}`);
      }
    }
    return 0;
  }

  if (sub === 'embed') {
    let dir: string | undefined;
    let intoPath: string | undefined;
    let slot: string | undefined;
    let title: string | undefined;
    let lead: string | undefined;
    let sectionTitle: string | undefined;
    let posterFileId: string | undefined;
    let posterMobileFileId: string | undefined;
    let audioFileId: string | undefined;
    let outPath: string | undefined;
    const assetFileIds: Record<string, string> = {};

    for (let i = 0; i < subArgs.length; i += 1) {
      const tok = subArgs[i]!;
      const readVal = (flag: string): string => {
        if (tok.startsWith(`${flag}=`)) return tok.slice(flag.length + 1);
        const next = subArgs[++i];
        if (!next) throw new Error(`Missing value for ${flag}.`);
        return next;
      };
      if (tok === '--dir' || tok.startsWith('--dir=')) dir = readVal('--dir');
      else if (tok === '--into' || tok.startsWith('--into=')) intoPath = readVal('--into');
      else if (tok === '--slot' || tok.startsWith('--slot=')) slot = readVal('--slot');
      else if (tok === '--title' || tok.startsWith('--title=')) title = readVal('--title');
      else if (tok === '--lead' || tok.startsWith('--lead=')) lead = readVal('--lead');
      else if (tok === '--section' || tok.startsWith('--section=')) sectionTitle = readVal('--section');
      else if (tok === '--poster-file-id' || tok.startsWith('--poster-file-id=')) {
        posterFileId = readVal('--poster-file-id');
      } else if (tok === '--poster-mobile-file-id' || tok.startsWith('--poster-mobile-file-id=')) {
        posterMobileFileId = readVal('--poster-mobile-file-id');
      } else if (tok === '--audio-file-id' || tok.startsWith('--audio-file-id=')) {
        audioFileId = readVal('--audio-file-id');
      } else if (tok === '--asset-file-id' || tok.startsWith('--asset-file-id=')) {
        const raw = readVal('--asset-file-id');
        for (const pair of raw.split(',')) {
          const eq = pair.indexOf('=');
          if (eq <= 0) throw new Error(`Invalid --asset-file-id "${raw}": expected key=fileId.`);
          assetFileIds[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
        }
      } else if (tok === '--out' || tok.startsWith('--out=')) {
        outPath = readVal('--out');
      } else {
        throw new Error(`Unknown option "${tok}" for "pharos impulse embed".`);
      }
    }

    if (!dir) {
      throw new Error('Missing --dir <impulse-out-dir> for "pharos impulse embed".');
    }
    if (intoPath && (title !== undefined || lead !== undefined)) {
      throw new Error('Cannot combine --into with --title or --lead; --into merges into an existing report template.');
    }
    if (intoPath && !outPath) {
      throw new Error('Missing --out <report.html> for "pharos impulse embed --into" (keeps large merged HTML off stdout).');
    }
    if (slot !== undefined && !intoPath) {
      throw new Error('--slot can only be used together with --into.');
    }

    const baseCwd = io.cwd ?? process.cwd();
    const resolvedDir = resolve(baseCwd, dir);
    const bundle = loadImpulseEmbedBundle(resolvedDir);
    const detectedThumbnails = detectImpulseThumbnails(resolvedDir);
    const embedOpts: BuildImpulseEmbedOptions = {
      ...(sectionTitle !== undefined ? { sectionTitle } : {}),
      ...(posterFileId !== undefined ? { posterFileId } : {}),
      ...(posterMobileFileId !== undefined ? { posterMobileFileId } : {}),
      ...(audioFileId !== undefined ? { audioFileId } : {}),
      ...(Object.keys(assetFileIds).length > 0 ? { assetFileIds } : {}),
    };

    if (intoPath) {
      const resolvedInto = resolve(baseCwd, intoPath);
      if (!existsSync(resolvedInto)) {
        throw new Error(`Template HTML file not found at ${resolvedInto}.`);
      }
      const templateHtml = readFileSync(resolvedInto, 'utf8');
      const merged = mergeImpulseEmbedIntoReportHtml(templateHtml, bundle, {
        ...embedOpts,
        ...(slot !== undefined ? { slot, explicitSlot: true } : {}),
      });
      const resolvedOut = resolve(baseCwd, outPath!);
      mkdirSync(dirname(resolvedOut), { recursive: true });
      const tmpOut = `${resolvedOut}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        writeFileSync(tmpOut, merged.html, 'utf8');
        renameSync(tmpOut, resolvedOut);
      } catch (err) {
        try {
          unlinkSync(tmpOut);
        } catch {
          // Ignore cleanup failure
        }
        throw err;
      }
      io.stdout(
        JSON.stringify(
          {
            outPath: resolvedOut,
            byteLength: merged.byteLength,
            sha256: merged.sha256,
            slot: merged.slot,
            ...(merged.mountId ? { mountId: merged.mountId } : {}),
            impulseHash: merged.impulseHash,
            valid: true,
            ...(detectedThumbnails.desktop16x9 || detectedThumbnails.mobile9x16
              ? { detectedThumbnails }
              : {}),
          },
          null,
          2,
        ),
      );
      return 0;
    }

    const output = title
      ? wrapImpulseEmbedAsReport(bundle, {
          ...embedOpts,
          title,
          ...(lead !== undefined ? { lead } : {}),
        })
      : JSON.stringify(
          {
            ...buildImpulseEmbedFragment(bundle, embedOpts),
            ...(detectedThumbnails.desktop16x9 || detectedThumbnails.mobile9x16
              ? { detectedThumbnails }
              : {}),
          },
          null,
          2,
        );

    if (outPath) {
      const resolvedOut = resolve(baseCwd, outPath);
      mkdirSync(dirname(resolvedOut), { recursive: true });
      writeFileSync(resolvedOut, output, 'utf8');
      io.stdout(`Wrote Impulse embed output to ${resolvedOut}`);
    } else {
      io.stdout(output);
    }
    return 0;
  }

  // Transparent version-agnostic passthrough to live Impulse CLI (doctor, formats, build, render, or any future command)
  const install = resolveImpulseInstallation({
    ...(impulseDir !== undefined ? { impulseDir } : {}),
    ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
    ...(io.env !== undefined ? { env: io.env } : {}),
    ...(io.pharosRoot !== undefined ? { pharosRoot: io.pharosRoot } : {}),
  });

  const child = spawnSync(install.command, [...install.prefixArgs, sub, ...subArgs], {
    cwd: io.cwd ?? process.cwd(),
    env: io.env ?? process.env,
    stdio: io.capturePassthroughOutput ? 'pipe' : 'inherit',
    encoding: 'utf8',
    shell: false,
  });

  if (io.capturePassthroughOutput) {
    const outText = typeof child.stdout === 'string' ? child.stdout.replace(/\r?\n$/, '') : '';
    const errText = typeof child.stderr === 'string' ? child.stderr.replace(/\r?\n$/, '') : '';
    if (outText) io.stdout(outText);
    if (errText) io.stderr(errText);
  }

  if (child.error) {
    io.stderr(
      `Failed to launch Impulse (${install.command}): ${child.error.message}. Set PHAROS_IMPULSE_DIR or install impulse-video.`,
    );
    return 1;
  }
  return typeof child.status === 'number' ? child.status : 1;
}

/**
 * Lists files inside a directory recursively only for diagnostics if needed — kept unused here
 * to avoid unnecessary filesystem walks.
 */
export function listImpulseSkillFiles(skillDir: string): string[] {
  const real = safeRealpath(skillDir);
  if (!real || !existsSync(real)) return [];
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  walk(real, '');
  return out.sort();
}
