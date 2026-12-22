#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const DESKTOP_DIR = resolve(__dirname, '..');
export const REPO_ROOT = resolve(DESKTOP_DIR, '../..');

export const MIN_PINNED_ELECTRON_MAJOR = 43;

const REQUIRED_DESKTOP_DIST_FILES = ['main.js', 'runtime.js', 'updates.js', 'preload.cjs'];

const REQUIRED_SERVER_DIST_FILES = [
  'agent-connection.js',
  'auth.js',
  'db.js',
  'events.js',
  'friction-ledger.js',
  'http.js',
  'impulse.js',
  'index.js',
  'mcp.js',
  'paths.js',
  'report-uploads.js',
  'document-text.js',
  'read-document.js',
  'search.js',
  'seed-example-reports.js',
  'seed.js',
  'server-api.js',
  'setup.js',
  'store-interface.js',
];

const FORBIDDEN_PRIVATE_IP_PATTERNS = [
  /\b192\.168\.\d{1,3}\.\d{1,3}\b/,
  /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/,
  /\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/,
];

function normalizeForCompare(targetPath) {
  const abs = resolve(targetPath);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function isSameOrAncestor(candidate, descendant) {
  const rel = relative(candidate, descendant);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function requiredArtifactPaths(rootDir = REPO_ROOT) {
  const root = resolve(rootDir);
  const desktopDir = join(root, 'apps', 'desktop');
  const serverDir = join(root, 'apps', 'server');
  const webDir = join(root, 'apps', 'web');
  const schemaDir = join(root, 'packages', 'schema');

  return [
    join(root, 'package.json'),
    join(root, 'LICENSE'),
    join(root, 'skills', 'pharos-reporter', 'SKILL.md'),
    join(desktopDir, 'package.json'),
    join(desktopDir, 'electron-builder.yml'),
    join(desktopDir, 'build', 'entitlements.mac.plist'),
    join(desktopDir, 'build', 'entitlements.mac.inherit.plist'),
    join(schemaDir, 'package.json'),
    join(schemaDir, 'dist', 'index.js'),
    join(serverDir, 'package.json'),
    join(webDir, 'dist', 'index.html'),
    join(webDir, 'dist', 'THIRD-PARTY-LICENSES.txt'),
    ...REQUIRED_DESKTOP_DIST_FILES.map((file) => join(desktopDir, 'dist', file)),
    ...REQUIRED_SERVER_DIST_FILES.map((file) => join(serverDir, 'dist', file)),
  ];
}

/**
 * Returns true when all workspace build outputs required for desktop staging exist on disk.
 */
export function hasBuiltWorkspaceArtifacts(rootDir = REPO_ROOT) {
  return requiredArtifactPaths(rootDir).every((file) => existsSync(file));
}

function extractYamlSection(yamlText, sectionName) {
  const lines = yamlText.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => new RegExp(`^${sectionName}:\\s*$`).test(line));
  if (startIdx === -1) return '';
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^[A-Za-z0-9_-]+:/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

/**
 * Validates apps/desktop/electron-builder.yml against Pharos open-source packaging invariants.
 */
export function validateElectronBuilderConfig(yamlText) {
  if (typeof yamlText !== 'string' || !yamlText.trim()) {
    throw new Error('electron-builder.yml is empty.');
  }

  for (const pattern of FORBIDDEN_PRIVATE_IP_PATTERNS) {
    if (pattern.test(yamlText)) {
      throw new Error(`electron-builder.yml must not embed private LAN IP addresses (${pattern}).`);
    }
  }

  const appIdMatch = /^appId:\s*["']?([^\s"']+)["']?\s*$/m.exec(yamlText);
  if (!appIdMatch || appIdMatch[1] !== 'com.zuboto.pharos') {
    throw new Error(
      `electron-builder.yml must set appId to "com.zuboto.pharos" (got "${appIdMatch?.[1] ?? 'missing'}").`,
    );
  }

  if (!/Apache-2\.0/.test(yamlText)) {
    throw new Error('electron-builder.yml must declare Apache-2.0 license/copyright metadata.');
  }

  const electronVerMatch = /^electronVersion:\s*["']?(\d+)\.(\d+)\.(\d+)["']?\s*$/m.exec(yamlText);
  if (!electronVerMatch) {
    throw new Error(
      `electron-builder.yml must pin an explicit supported electronVersion >= ${MIN_PINNED_ELECTRON_MAJOR}.0.0.`,
    );
  }
  const electronMajor = Number(electronVerMatch[1]);
  if (!Number.isInteger(electronMajor) || electronMajor < MIN_PINNED_ELECTRON_MAJOR) {
    throw new Error(
      `electron-builder.yml electronVersion must pin an actively supported release >= ${MIN_PINNED_ELECTRON_MAJOR}.0.0 (got ${electronVerMatch[1]}.${electronVerMatch[2]}.${electronVerMatch[3]}).`,
    );
  }

  const dirsSection = extractYamlSection(yamlText, 'directories');
  const macSection = extractYamlSection(yamlText, 'mac');
  const winSection = extractYamlSection(yamlText, 'win');
  const linuxSection = extractYamlSection(yamlText, 'linux');
  const asarUnpackSection = extractYamlSection(yamlText, 'asarUnpack');
  const publishSection = extractYamlSection(yamlText, 'publish');

  if (!/target:\s*dmg\b/.test(macSection) || !/\barm64\b/.test(macSection) || !/\bx64\b/.test(macSection)) {
    throw new Error('electron-builder.yml must configure macOS dmg target for arm64 and x64.');
  }
  if (!/target:\s*nsis\b/.test(winSection)) {
    throw new Error('electron-builder.yml must configure Windows nsis (.exe) target.');
  }
  if (!/target:\s*AppImage\b/.test(linuxSection)) {
    throw new Error('electron-builder.yml must configure Linux AppImage target.');
  }
  if (!/^\s+app:\s*dist\/stage\s*$/m.test(dirsSection)) {
    throw new Error('electron-builder.yml must point directories.app to dist/stage.');
  }
  if (!/^npmRebuild:\s*false\s*$/m.test(yamlText)) {
    throw new Error('electron-builder.yml must set npmRebuild: false (uses built-in node:sqlite).');
  }
  if (!/^\s+hardenedRuntime:\s*true\s*$/m.test(macSection)) {
    throw new Error('electron-builder.yml must enable mac.hardenedRuntime: true.');
  }
  if (!/^\s+entitlements:\s*build\/entitlements\.mac\.plist\s*$/m.test(macSection)) {
    throw new Error(
      'electron-builder.yml must set mac.entitlements to build/entitlements.mac.plist.',
    );
  }
  if (!/^\s+entitlementsInherit:\s*build\/entitlements\.mac\.inherit\.plist\s*$/m.test(macSection)) {
    throw new Error(
      'electron-builder.yml must set mac.entitlementsInherit to build/entitlements.mac.inherit.plist.',
    );
  }
  if (!/^\s+-\s*["']?skills\/\*\*["']?\s*$/m.test(asarUnpackSection)) {
    throw new Error(
      'electron-builder.yml must unpack skills/** via asarUnpack for in-app Agent Setup.',
    );
  }
  if (
    !/^\s+-\s*provider:\s*github\s*$/m.test(publishSection) ||
    !/^\s+owner:\s*zuboto-dev\s*$/m.test(publishSection) ||
    !/^\s+repo:\s*pharos\s*$/m.test(publishSection)
  ) {
    throw new Error(
      'electron-builder.yml must configure GitHub publish metadata (owner: zuboto-dev, repo: pharos) for opt-in updates.',
    );
  }

  return {
    appId: appIdMatch[1],
    electronVersion: `${electronVerMatch[1]}.${electronVerMatch[2]}.${electronVerMatch[3]}`,
  };
}

/**
 * Validates macOS Hardened Runtime entitlements plist files so only minimal required
 * V8/Chromium JIT entitlements are enabled and unsafe relaxations stay forbidden.
 */
export function validateMacEntitlementsPlist(plistXml, label = 'entitlements.mac.plist') {
  if (typeof plistXml !== 'string' || !plistXml.includes('<plist version="1.0">')) {
    throw new Error(`${label} must be a valid Apple XML plist 1.0 document.`);
  }
  const requiredKeys = [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
  ];
  for (const key of requiredKeys) {
    const pattern = new RegExp(`<key>${key.replace(/\./g, '\\.')}</key>\\s*<true\\s*/>`);
    if (!pattern.test(plistXml)) {
      throw new Error(`${label} must enable ${key}.`);
    }
  }
  const forbiddenKeys = [
    'com.apple.security.get-task-allow',
    'com.apple.security.cs.allow-dyld-environment-variables',
    'com.apple.security.cs.disable-library-validation',
  ];
  for (const key of forbiddenKeys) {
    const pattern = new RegExp(`<key>${key.replace(/\./g, '\\.')}</key>\\s*<true\\s*/>`);
    if (pattern.test(plistXml)) {
      throw new Error(`${label} must not enable ${key}.`);
    }
  }
}

/**
 * Verifies all compiled workspace artifacts and packaging metadata before staging.
 */
export function verifyBuiltArtifacts(rootDir = REPO_ROOT) {
  const root = resolve(rootDir);
  const desktopDir = join(root, 'apps', 'desktop');
  const serverDir = join(root, 'apps', 'server');
  const requiredFiles = requiredArtifactPaths(root);

  const missing = requiredFiles.filter((file) => !existsSync(file));
  if (missing.length > 0) {
    const relList = missing.map((file) => relative(root, file)).join(', ');
    throw new Error(
      `Missing required built desktop artifacts (${relList}). Run "pnpm build" first.`,
    );
  }

  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const serverPkg = JSON.parse(readFileSync(join(serverDir, 'package.json'), 'utf8'));
  const desktopPkg = JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8'));

  if (desktopPkg.version !== serverPkg.version || desktopPkg.version !== rootPkg.version) {
    throw new Error(
      `Version mismatch across workspace packages: root=${rootPkg.version}, server=${serverPkg.version}, desktop=${desktopPkg.version}.`,
    );
  }
  if (desktopPkg.license !== 'Apache-2.0') {
    throw new Error(
      `Expected @pharos/desktop license "Apache-2.0", got "${String(desktopPkg.license)}".`,
    );
  }

  const preloadSource = readFileSync(join(desktopDir, 'dist', 'preload.cjs'), 'utf8');
  if (/\bexports\b|\bimport\s|\bexport\s/.test(preloadSource)) {
    throw new Error(
      'Compiled apps/desktop/dist/preload.cjs contains unsupported ESM or exports references for sandbox: true.',
    );
  }

  const builderYaml = readFileSync(join(desktopDir, 'electron-builder.yml'), 'utf8');
  const builderMeta = validateElectronBuilderConfig(builderYaml);

  validateMacEntitlementsPlist(
    readFileSync(join(desktopDir, 'build', 'entitlements.mac.plist'), 'utf8'),
    'apps/desktop/build/entitlements.mac.plist',
  );
  validateMacEntitlementsPlist(
    readFileSync(join(desktopDir, 'build', 'entitlements.mac.inherit.plist'), 'utf8'),
    'apps/desktop/build/entitlements.mac.inherit.plist',
  );

  return {
    version: desktopPkg.version,
    license: desktopPkg.license,
    appId: builderMeta.appId,
    electronVersion: builderMeta.electronVersion,
    checkedFiles: requiredFiles.map((file) => relative(root, file)),
  };
}

/**
 * Refuses unsafe stage directory targets before wiping/recreating the staged bundle.
 */
export function assertSafeStageDir(stageDir, rootDir = REPO_ROOT) {
  const resolvedStage = normalizeForCompare(stageDir);
  const resolvedRoot = normalizeForCompare(rootDir);
  const resolvedHome = normalizeForCompare(homedir());
  const resolvedTmp = normalizeForCompare(tmpdir());

  if (dirname(resolvedStage) === resolvedStage) {
    throw new Error(`Refusing to use filesystem root as stage directory: ${resolvedStage}`);
  }
  if (resolvedStage === resolvedHome || resolvedStage === resolvedTmp) {
    throw new Error(`Refusing to use home or temp root as stage directory: ${resolvedStage}`);
  }
  if (isSameOrAncestor(resolvedStage, resolvedRoot)) {
    throw new Error(
      `Refusing to use repository root or ancestor as stage directory: ${resolvedStage}`,
    );
  }

  if (!existsSync(resolvedStage)) {
    return;
  }

  const stat = lstatSync(resolvedStage);
  if (!stat.isDirectory()) {
    throw new Error(`Stage path exists and is not a directory: ${resolvedStage}`);
  }

  const entries = readdirSync(resolvedStage);
  if (entries.length === 0) {
    return;
  }

  const defaultDesktopStage = normalizeForCompare(join(resolvedRoot, 'apps', 'desktop', 'dist', 'stage'));
  if (resolvedStage === defaultDesktopStage) {
    return;
  }

  const pkgFile = join(resolvedStage, 'package.json');
  if (existsSync(pkgFile)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgFile, 'utf8'));
      if (parsed?.name === 'pharos-desktop') {
        return;
      }
    } catch {
      // Fall through to refusal
    }
  }

  throw new Error(
    `Refusing to overwrite non-empty directory that is not a Pharos Desktop stage: ${resolvedStage}`,
  );
}

function resolveInstalledPackageDir(fromDir, pkgName) {
  let cur = resolve(fromDir);
  while (true) {
    const candidate = join(cur, 'node_modules', pkgName, 'package.json');
    if (existsSync(candidate)) {
      return dirname(realpathSync(candidate));
    }
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function copyPackageTree(srcDir, destDir, pkgName) {
  mkdirSync(dirname(destDir), { recursive: true });
  cpSync(srcDir, destDir, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      const rel = relative(srcDir, src);
      if (!rel) return true;
      const segments = rel.split(sep);
      if (segments.includes('node_modules') || segments.includes('.DS_Store')) {
        return false;
      }
      if (pkgName === '@pharos/schema' || pkgName === '@pharos/server') {
        const top = segments[0];
        if (
          top === 'src' ||
          top === 'tsconfig.json' ||
          top === 'tsconfig.build.json' ||
          top === 'vitest.config.ts'
        ) {
          return false;
        }
        if (rel.endsWith('.map') || rel.endsWith('.test.js') || rel.endsWith('.test.d.ts')) {
          return false;
        }
      }
      return true;
    },
  });

  // Strip workspace:* specifiers inside staged @pharos/* package.json so electron-builder
  // dependency collectors resolve cleanly from staged node_modules without pnpm workspace links.
  if (pkgName === '@pharos/server' || pkgName === '@pharos/schema') {
    const destPkgPath = join(destDir, 'package.json');
    if (existsSync(destPkgPath)) {
      const parsed = JSON.parse(readFileSync(destPkgPath, 'utf8'));
      if (parsed.dependencies && typeof parsed.dependencies === 'object') {
        for (const [k, v] of Object.entries(parsed.dependencies)) {
          if (typeof v === 'string' && v.startsWith('workspace:')) {
            parsed.dependencies[k] = parsed.version;
          }
        }
      }
      delete parsed.devDependencies;
      writeFileSync(destPkgPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    }
  }
}

/**
 * Stages the full dereferenced production dependency closure into `stageNodeModules`
 * and returns a sorted `{ [pkgName]: version }` map for the staged app's `package.json`.
 */
function stageProdDependencies(rootPkgDir, stageNodeModules) {
  mkdirSync(stageNodeModules, { recursive: true });
  const hoisted = new Map();

  function walk(pkgRealDir, targetPkgDir, ancestorRealDirs) {
    const pkg = JSON.parse(readFileSync(join(pkgRealDir, 'package.json'), 'utf8'));
    const requiredDeps = Object.keys(pkg.dependencies ?? {});
    const optionalDeps = [
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ];
    const seen = new Set();

    for (const [depName, isRequired] of [
      ...requiredDeps.map((n) => [n, true]),
      ...optionalDeps.map((n) => [n, false]),
    ]) {
      if (seen.has(depName) || depName === 'electron') continue;
      seen.add(depName);

      const depRealDir = resolveInstalledPackageDir(pkgRealDir, depName);
      if (!depRealDir) {
        if (isRequired) {
          throw new Error(
            `Missing production dependency "${depName}" required by "${pkg.name}" (${pkgRealDir}). Run "pnpm install" first.`,
          );
        }
        continue;
      }

      const depPkg = JSON.parse(readFileSync(join(depRealDir, 'package.json'), 'utf8'));
      const depVersion = String(depPkg.version ?? '0.0.0');
      const existing = hoisted.get(depName);

      let nextTargetDir;
      if (!existing) {
        nextTargetDir = join(stageNodeModules, depName);
        hoisted.set(depName, { version: depVersion, realDir: depRealDir });
        copyPackageTree(depRealDir, nextTargetDir, depName);
      } else if (existing.version === depVersion) {
        continue;
      } else {
        nextTargetDir = join(targetPkgDir, 'node_modules', depName);
        if (existsSync(nextTargetDir) || ancestorRealDirs.has(depRealDir)) {
          continue;
        }
        copyPackageTree(depRealDir, nextTargetDir, depName);
      }

      if (!ancestorRealDirs.has(depRealDir)) {
        const nextAncestors = new Set(ancestorRealDirs);
        nextAncestors.add(depRealDir);
        walk(depRealDir, nextTargetDir, nextAncestors);
      }
    }
  }

  const realRootPkgDir = realpathSync(rootPkgDir);
  walk(realRootPkgDir, dirname(stageNodeModules), new Set([realRootPkgDir]));

  const sortedDeps = {};
  for (const name of [...hoisted.keys()].sort((a, b) => a.localeCompare(b))) {
    sortedDeps[name] = hoisted.get(name).version;
  }
  return sortedDeps;
}

/**
 * Builds the staged Electron app package.json including explicit production `dependencies`
 * so electron-builder retains every staged runtime module inside `app.asar`.
 */
export function buildStagedPackageJson(version, dependencies) {
  const sortedDependencies = {};
  for (const name of Object.keys(dependencies).sort((a, b) => a.localeCompare(b))) {
    const spec = String(dependencies[name]);
    if (spec.startsWith('workspace:')) {
      throw new Error(`Staged dependency "${name}" must use a concrete version, not "${spec}".`);
    }
    sortedDependencies[name] = spec;
  }
  return {
    name: 'pharos-desktop',
    productName: 'Pharos',
    version,
    description:
      'Calm, local-first progress board, visual report library, and 8-tool MCP workspace',
    private: true,
    type: 'module',
    main: 'dist/main.js',
    license: 'Apache-2.0',
    homepage: 'https://pharos.zuboto.com',
    author: 'Pharos Contributors',
    engines: {
      node: '^22.13.0 || ^24.0.0 || >=26.0.0',
      electron: '>=35.0.0',
    },
    dependencies: sortedDependencies,
  };
}

function countFilesAndVerifyNoSymlinks(dir) {
  let count = 0;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to stage symlink in desktop bundle: ${full}`);
    }
    if (stat.isDirectory()) {
      count += countFilesAndVerifyNoSymlinks(full);
    } else if (stat.isFile()) {
      count += 1;
    }
  }
  return count;
}

/**
 * Verifies compiled artifacts and stages a self-contained, symlink-free Electron app
 * directory ready for `electron-builder`.
 */
export function stageDesktopApp(options = {}) {
  const rootDir = resolve(options.rootDir ?? REPO_ROOT);
  const desktopDir = join(rootDir, 'apps', 'desktop');
  const webDistDir = join(rootDir, 'apps', 'web', 'dist');
  const verification = verifyBuiltArtifacts(rootDir);

  if (options.checkOnly) {
    return {
      checkOnly: true,
      ...verification,
      stageDir: null,
      stagedFileCount: 0,
      stagedDependencies: {},
    };
  }

  const stageDir = resolve(options.stageDir ?? join(desktopDir, 'dist', 'stage'));
  assertSafeStageDir(stageDir, rootDir);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(join(stageDir, 'dist'), { recursive: true });
  mkdirSync(join(stageDir, 'web'), { recursive: true });
  mkdirSync(join(stageDir, 'skills', 'pharos-reporter'), { recursive: true });

  for (const file of REQUIRED_DESKTOP_DIST_FILES) {
    cpSync(join(desktopDir, 'dist', file), join(stageDir, 'dist', file));
  }

  cpSync(webDistDir, join(stageDir, 'web'), {
    recursive: true,
    dereference: true,
    filter: (src) => !src.endsWith('.DS_Store'),
  });

  cpSync(
    join(rootDir, 'skills', 'pharos-reporter'),
    join(stageDir, 'skills', 'pharos-reporter'),
    {
      recursive: true,
      dereference: true,
      filter: (src) => !src.endsWith('.DS_Store'),
    },
  );

  const stagedDependencies = stageProdDependencies(desktopDir, join(stageDir, 'node_modules'));
  if (!stagedDependencies['electron-updater']) {
    throw new Error(
      'Expected production dependency "electron-updater" to be staged in apps/desktop.',
    );
  }
  const stagedPkg = buildStagedPackageJson(verification.version, stagedDependencies);

  writeFileSync(join(stageDir, 'package.json'), `${JSON.stringify(stagedPkg, null, 2)}\n`, 'utf8');
  cpSync(join(rootDir, 'LICENSE'), join(stageDir, 'LICENSE'));

  const stagedFileCount = countFilesAndVerifyNoSymlinks(stageDir);

  return {
    checkOnly: false,
    ...verification,
    stageDir,
    stagedFileCount,
    stagedDependencies,
  };
}

export function parseStageArgs(argv) {
  const opts = { checkOnly: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check-only') {
      opts.checkOnly = true;
    } else if (arg === '--stage-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --stage-dir.');
      }
      opts.stageDir = value;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(__filename) === realpathSync(resolve(entry));
  } catch {
    return resolve(__filename) === resolve(entry);
  }
}

if (isDirectExecution()) {
  let opts;
  try {
    opts = parseStageArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[desktop] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (opts.help) {
    console.log(
      [
        'Usage: node apps/desktop/scripts/stage-desktop.mjs [options]',
        '',
        'Options:',
        '  --check-only        Verify built artifacts and electron-builder.yml without staging files',
        '  --stage-dir <path>  Staging output directory (default: apps/desktop/dist/stage)',
        '  -h, --help          Show this help message',
      ].join('\n'),
    );
    process.exit(0);
  }

  try {
    const result = stageDesktopApp(opts);
    console.log(
      `[desktop] verified ${result.checkedFiles.length} build artifacts (v${result.version}, appId=${result.appId}, electron=${result.electronVersion})`,
    );
    if (!result.checkOnly && result.stageDir) {
      const depCount = Object.keys(result.stagedDependencies).length;
      console.log(
        `[desktop] staged Electron app bundle: ${result.stageDir} (${result.stagedFileCount} files, ${depCount} runtime packages, 0 symlinks)`,
      );
      console.log(
        '[desktop] package with: (cd apps/desktop && npx --yes electron-builder@26.0.12 --config electron-builder.yml)',
      );
    }
  } catch (err) {
    console.error(`[desktop] staging failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
