import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  cpSync,
  existsSync,
  fstatSync,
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
import { stripJsCommentsPreservingStrings } from '@pharos/schema';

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
  audioFileId?: string;
  assetFileIds?: Record<string, string>;
}

export interface WrapImpulseReportOptions extends BuildImpulseEmbedOptions {
  title: string;
  lead?: string;
  honestyNote?: string;
}

const IMPULSE_PACKAGE_NAME = 'impulse-video';
const IMPULSE_SKILL_NAME = 'impulse-pharos-video';
const IMPULSE_SKILL_REL = join('skills', IMPULSE_SKILL_NAME);
const IMPULSE_MANAGED_MARKER = '.pharos-impulse-managed';
const SAFE_FILE_ID_RE = /^[A-Za-z0-9_-]{2,80}$/;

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

    // Exact set equality for both files (detects additions, edits, AND deletions) and dirs (supports original empty dirs)
    const actualFileKeys = Object.keys(actual.files);
    const expectedFileKeys = Object.keys(verifiedFiles);
    if (actualFileKeys.length !== expectedFileKeys.length) return { state: 'modified' };
    for (const relPath of expectedFileKeys) {
      if (actual.files[relPath] !== verifiedFiles[relPath]) return { state: 'modified' };
    }

    if (actual.dirs.length !== verifiedDirSet.size) return { state: 'modified' };
    for (const d of actual.dirs) {
      if (!verifiedDirSet.has(d)) return { state: 'modified' };
    }

    return { state: 'clean', files: verifiedFiles, dirs: [...verifiedDirSet] };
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
        actions.push({
          client: target.client,
          action: 'preserve',
          path: target.path,
          target: null,
          detail: 'preserved unmanaged existing skill directory',
        });
        continue;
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
        if (stagedCleaned || !pathExistsNoFollow(copyStagingDir)) return;
        stagedCleaned = true;
        try {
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
          // Best-effort cleanup of private staging directory
        }
      };
      let claimedRoot: { dev: bigint; ino: bigint } | null = null;
      const createdTargetFiles: Array<{
        relPath: string;
        sha256: string | null;
        sourceBuf: Buffer | null;
        dev: bigint;
        ino: bigint;
      }> = [];
      const createdTargetDirs: string[] = [];
      const restoreRollbackDir = (rollbackDir: string) => {
        // Atomically claim target.path via mkdirSync so we NEVER overwrite a concurrently created empty dir on POSIX.
        try {
          mkdirSync(target.path);
        } catch (mkdirErr) {
          throw new Error(
            `Rollback preserved modified skill files at "${rollbackDir}" because "${target.path}" already exists.`,
            { cause: mkdirErr },
          );
        }
        for (const name of readdirSync(rollbackDir)) {
          renameSync(join(rollbackDir, name), join(target.path, name));
        }
        rmdirSync(rollbackDir);
      };
      const rollbackClaimedTarget = () => {
        if (!claimedRoot || !pathExistsNoFollow(target.path)) return;
        const rollbackDir = join(
          parentDir,
          `.${basename(target.path)}.pharos-rb-${process.pid}-${randomBytes(6).toString('hex')}`,
        );
        try {
          // Atomically move claimed target off the live path BEFORE verifying root/file inodes & hashes.
          renameSync(target.path, rollbackDir);
        } catch {
          return;
        }
        let deletedAny = false;
        let preservationError: Error | null = null;
        try {
          const rbRoot = lstatSync(rollbackDir, { bigint: true });
          const rootMatches =
            !rbRoot.isSymbolicLink() &&
            rbRoot.isDirectory() &&
            rbRoot.dev === claimedRoot.dev &&
            rbRoot.ino === claimedRoot.ino;
          if (!rootMatches) {
            // Live path was replaced (e.g. by a symlink or different directory); restore without scanning or deleting.
            if (rbRoot.isSymbolicLink() || !rbRoot.isDirectory()) {
              if (!pathExistsNoFollow(target.path)) {
                renameSync(rollbackDir, target.path);
              } else {
                preservationError = new Error(
                  `Rollback preserved replaced skill entry at "${rollbackDir}" because "${target.path}" already exists.`,
                );
              }
            } else {
              restoreRollbackDir(rollbackDir);
            }
            return;
          }

          const expectedFiles = new Map(createdTargetFiles.map((entry) => [entry.relPath, entry]));
          const expectedDirs = new Set(createdTargetDirs);
          const snap = scanManagedCopyTree(rollbackDir);
          let allOurs = snap.ok;
          if (snap.ok) {
            if (snap.dirs.some((d) => !expectedDirs.has(d))) allOurs = false;
            for (const [relPath, actualHash] of Object.entries(snap.files)) {
              const entry = expectedFiles.get(relPath);
              if (!entry) {
                allOurs = false;
                break;
              }
              const absPath = join(rollbackDir, relPath);
              const st = lstatSync(absPath, { bigint: true });
              if (
                st.isSymbolicLink() ||
                !st.isFile() ||
                st.dev !== entry.dev ||
                st.ino !== entry.ino
              ) {
                allOurs = false;
                break;
              }
              if (entry.sha256 !== null) {
                if (actualHash !== entry.sha256) {
                  allOurs = false;
                  break;
                }
              } else if (entry.sourceBuf !== null) {
                const actualBuf = readFileSync(absPath);
                if (
                  actualBuf.length > entry.sourceBuf.length ||
                  !actualBuf.equals(entry.sourceBuf.subarray(0, actualBuf.length))
                ) {
                  allOurs = false;
                  break;
                }
              } else {
                allOurs = false;
                break;
              }
            }
          }
          // Check marker too if it was placed in rollbackDir
          const markerPath = join(rollbackDir, IMPULSE_MANAGED_MARKER);
          if (allOurs && pathExistsNoFollow(markerPath)) {
            const entry = expectedFiles.get(IMPULSE_MANAGED_MARKER);
            const st = lstatSync(markerPath, { bigint: true });
            if (
              !entry ||
              st.isSymbolicLink() ||
              !st.isFile() ||
              st.dev !== entry.dev ||
              st.ino !== entry.ino
            ) {
              allOurs = false;
            } else if (entry.sha256 !== null) {
              if (createHash('sha256').update(readFileSync(markerPath)).digest('hex') !== entry.sha256) {
                allOurs = false;
              }
            } else if (entry.sourceBuf !== null) {
              const actualBuf = readFileSync(markerPath);
              if (
                actualBuf.length > entry.sourceBuf.length ||
                !actualBuf.equals(entry.sourceBuf.subarray(0, actualBuf.length))
              ) {
                allOurs = false;
              }
            } else {
              allOurs = false;
            }
          }
          if (!allOurs) {
            restoreRollbackDir(rollbackDir);
            return;
          }
          for (let k = createdTargetFiles.length - 1; k >= 0; k -= 1) {
            const p = join(rollbackDir, createdTargetFiles[k]!.relPath);
            if (pathExistsNoFollow(p)) {
              unlinkSync(p);
              deletedAny = true;
            }
          }
          for (let k = createdTargetDirs.length - 1; k >= 0; k -= 1) {
            const p = join(rollbackDir, createdTargetDirs[k]!);
            if (pathExistsNoFollow(p)) {
              rmdirSync(p);
              deletedAny = true;
            }
          }
          rmdirSync(rollbackDir);
          deletedAny = true;
        } catch (rbErr) {
          if (!deletedAny && pathExistsNoFollow(rollbackDir)) {
            try {
              const rbStat = lstatSync(rollbackDir);
              if (rbStat.isDirectory() && !rbStat.isSymbolicLink()) {
                restoreRollbackDir(rollbackDir);
              } else if (!pathExistsNoFollow(target.path)) {
                renameSync(rollbackDir, target.path);
              } else {
                preservationError = new Error(
                  `Rollback preserved skill files at "${rollbackDir}" because "${target.path}" already exists.`,
                  { cause: rbErr },
                );
              }
            } catch (restoreErr) {
              preservationError =
                restoreErr instanceof Error
                  ? restoreErr
                  : new Error(`Rollback preserved skill files at "${rollbackDir}".`);
            }
          }
        }
        if (preservationError) throw preservationError;
      };
      const placeFileExclusively = (src: string, relPath: string, expectedSha256: string) => {
        const dest = join(target.path, relPath);
        try {
          // Record source inode before linkSync with bigint precision so destination inode matches atomically.
          const srcStat = lstatSync(src, { bigint: true });
          linkSync(src, dest);
          createdTargetFiles.push({
            relPath,
            sha256: expectedSha256,
            sourceBuf: null,
            dev: srcStat.dev,
            ino: srcStat.ino,
          });
        } catch (linkErr) {
          const code = (linkErr as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV') {
            const mode = statSync(src).mode & 0o777;
            const buf = readFileSync(src);
            const fd = openSync(
              dest,
              fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
              mode,
            );
            const fst = fstatSync(fd, { bigint: true });
            const record: {
              relPath: string;
              sha256: string | null;
              sourceBuf: Buffer | null;
              dev: bigint;
              ino: bigint;
            } = {
              relPath,
              sha256: null,
              sourceBuf: buf,
              dev: fst.dev,
              ino: fst.ino,
            };
            createdTargetFiles.push(record);
            try {
              writeFileSync(fd, buf);
            } finally {
              closeSync(fd);
            }
            record.sha256 = expectedSha256;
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
        const markerContent =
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
          ) + '\n';
        const markerSha256 = createHash('sha256').update(markerContent, 'utf8').digest('hex');
        writeFileSync(join(copyStagingDir, IMPULSE_MANAGED_MARKER), markerContent, 'utf8');
        // Atomically claim target.path with mkdirSync (fails with EEXIST even if an empty dir was created concurrently).
        try {
          mkdirSync(target.path);
          const rootSt = lstatSync(target.path, { bigint: true });
          claimedRoot = { dev: rootSt.dev, ino: rootSt.ino };
        } catch (mkdirErr) {
          if ((mkdirErr as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') {
            cleanupCopyStaging();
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
        const dirsShallowFirst = [...copiedTree.dirs].sort(
          (a, b) => a.split(sep).length - b.split(sep).length,
        );
        for (const relDir of dirsShallowFirst) {
          mkdirSync(join(target.path, relDir));
          createdTargetDirs.push(relDir);
        }
        for (const [relPath, expectedHash] of Object.entries(copiedTree.files)) {
          placeFileExclusively(join(copyStagingDir, relPath), relPath, expectedHash);
        }
        placeFileExclusively(
          join(copyStagingDir, IMPULSE_MANAGED_MARKER),
          IMPULSE_MANAGED_MARKER,
          markerSha256,
        );
        cleanupCopyStaging();
      } catch (err) {
        rollbackClaimedTarget();
        cleanupCopyStaging();
        throw err;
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

/**
 * Builds a version-agnostic Swiss Base Kit section fragment from an Impulse `pharos_embed.json`
 * bundle (`{ css, markup, script }`). Preserves all Impulse styles and behavior across versions
 * and annotates `data-pharos-impulse="1"` + optional `data-pharos-poster` for Library thumbnails.
 */
export function buildImpulseEmbedFragment(
  embed: ImpulseEmbedBundle,
  options: BuildImpulseEmbedOptions = {},
): { css: string; sectionHtml: string; script: string } {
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
  const patchedScript = patchImpulseScriptMediaUrls(embed.script, {
    ...(options.audioFileId !== undefined ? { audioFileId: options.audioFileId } : {}),
    ...(options.assetFileIds !== undefined ? { assetFileIds: options.assetFileIds } : {}),
  });

  const safeCss = embed.css.replace(/<\/style/gi, '<\\/style');
  const safeScript = patchedScript.replace(/<\/script/gi, '<\\/script');
  const sectionHtml = [
    `<section class="sec" data-section="${escapeHtml(sectionTitle)}" data-pharos-impulse="1"${posterAttr}>`,
    `  <h2><span class="sec-num">${sectionNumber}</span>${escapeHtml(sectionTitle)}</h2>`,
    embed.markup,
    `</section>`,
  ].join('\n');

  return { css: safeCss, sectionHtml, script: safeScript };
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
    '  --dir <path>            Impulse output directory containing pharos_embed.json (or file path)',
    '  --title <text>          Emit a full Swiss Base Kit report with this <h1> title (otherwise prints JSON fragment)',
    '  --lead <text>           Optional 1-sentence lead under <h1> (with --title)',
    '  --section <text>        Section title (default: "Video Walkthrough")',
    '  --poster-file-id <id>   Attach data-pharos-poster="/api/files/<id>/content" for Library thumbnails',
    '  --audio-file-id <id>    Rewrite DATA.audioSrc to /api/files/<id>/content',
    '  --asset-file-id <k=id>  Rewrite DATA.assets[k] to /api/files/<id>/content (repeatable)',
    '  --out <file.html>       Write output to a file instead of stdout',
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
    let title: string | undefined;
    let lead: string | undefined;
    let sectionTitle: string | undefined;
    let posterFileId: string | undefined;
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
      else if (tok === '--title' || tok.startsWith('--title=')) title = readVal('--title');
      else if (tok === '--lead' || tok.startsWith('--lead=')) lead = readVal('--lead');
      else if (tok === '--section' || tok.startsWith('--section=')) sectionTitle = readVal('--section');
      else if (tok === '--poster-file-id' || tok.startsWith('--poster-file-id=')) {
        posterFileId = readVal('--poster-file-id');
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
    const bundle = loadImpulseEmbedBundle(dir);
    const embedOpts: BuildImpulseEmbedOptions = {
      ...(sectionTitle !== undefined ? { sectionTitle } : {}),
      ...(posterFileId !== undefined ? { posterFileId } : {}),
      ...(audioFileId !== undefined ? { audioFileId } : {}),
      ...(Object.keys(assetFileIds).length > 0 ? { assetFileIds } : {}),
    };

    const output = title
      ? wrapImpulseEmbedAsReport(bundle, {
          ...embedOpts,
          title,
          ...(lead !== undefined ? { lead } : {}),
        })
      : JSON.stringify(buildImpulseEmbedFragment(bundle, embedOpts), null, 2);

    if (outPath) {
      writeFileSync(resolve(outPath), output, 'utf8');
      io.stdout(`Wrote Impulse embed output to ${resolve(outPath)}`);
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
