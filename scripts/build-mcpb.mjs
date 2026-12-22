#!/usr/bin/env node
import { spawn } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const REPO_ROOT = resolve(__dirname, '..');

export const EXPECTED_MCP_TOOLS = [
  'list_projects',
  'project_snapshot',
  'list_inbox',
  'upsert_progress',
  'publish_document',
  'attach_file',
  'ask_decision',
  'read_document',
];

const STDIO_SERVER_FILES = [
  'agent-connection.js',
  'auth.js',
  'db.js',
  'friction-ledger.js',
  'mcp-stdio.js',
  'mcp.js',
  'mention-groups.js',
  'paths.js',
  'document-text.js',
  'read-document.js',
  'search.js',
  'store-interface.js',
];

const FIXED_DOS_TIME = 0; // 00:00:00
const FIXED_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
const ZIP_UTF8_FLAG = 0x0800;

/**
 * Validates an MCPB manifest object against Pharos's Node stdio bundle contract.
 */
export function validateMcpbManifest(manifest, expectedTools = EXPECTED_MCP_TOOLS) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('MCPB manifest must be a JSON object.');
  }
  if (manifest.manifest_version !== '0.2' && manifest.manifest_version !== '0.3') {
    throw new Error(
      `Unsupported manifest_version "${String(manifest.manifest_version)}": expected "0.2" or "0.3".`,
    );
  }
  if (typeof manifest.name !== 'string' || !/^[a-z0-9-]+$/.test(manifest.name)) {
    throw new Error(`Invalid manifest name "${String(manifest.name)}".`);
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error('Manifest version must be a non-empty string.');
  }
  if (manifest.license !== 'Apache-2.0') {
    throw new Error(`Expected license "Apache-2.0", got "${String(manifest.license)}".`);
  }
  if (manifest.server?.type !== 'node') {
    throw new Error(`Expected server.type "node", got "${String(manifest.server?.type)}".`);
  }
  if (manifest.server?.entry_point !== 'server/mcp-stdio.js') {
    throw new Error(
      `Expected server.entry_point "server/mcp-stdio.js", got "${String(manifest.server?.entry_point)}".`,
    );
  }
  const mcpConfig = manifest.server?.mcp_config;
  if (
    mcpConfig?.command !== 'node' ||
    !Array.isArray(mcpConfig?.args) ||
    !mcpConfig.args.includes('${__dirname}/server/mcp-stdio.js')
  ) {
    throw new Error(
      'server.mcp_config must execute "node" with "${__dirname}/server/mcp-stdio.js".',
    );
  }
  const nodeRange = manifest.compatibility?.runtimes?.node;
  if (typeof nodeRange !== 'string' || !nodeRange.includes('22.13')) {
    throw new Error(
      `compatibility.runtimes.node must declare Node 22.13+ (got "${String(nodeRange)}").`,
    );
  }
  if (!Array.isArray(manifest.tools)) {
    throw new Error('Manifest must declare a static tools array.');
  }
  const declaredToolNames = manifest.tools.map((t) => t?.name);
  if (
    declaredToolNames.length !== expectedTools.length ||
    declaredToolNames.some((name, idx) => name !== expectedTools[idx])
  ) {
    throw new Error(
      `Manifest tools mismatch. Expected [${expectedTools.join(', ')}], got [${declaredToolNames.join(', ')}].`,
    );
  }
  return manifest;
}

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

/**
 * Refuses dangerous `--stage-dir` targets before wiping/recreating the staging directory.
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

  // Allow overwriting an existing stage directory only if it already looks like a Pharos MCPB stage
  const defaultMcpbRoot = normalizeForCompare(join(resolvedRoot, 'dist', 'mcpb'));
  const relFromDefaultMcpb = relative(defaultMcpbRoot, resolvedStage);
  const underDefaultMcpb =
    relFromDefaultMcpb !== '' &&
    !relFromDefaultMcpb.startsWith('..') &&
    !isAbsolute(relFromDefaultMcpb);
  if (underDefaultMcpb) {
    return;
  }

  const manifestFile = join(resolvedStage, 'manifest.json');
  const pkgFile = join(resolvedStage, 'package.json');
  if (existsSync(manifestFile) && existsSync(pkgFile)) {
    try {
      const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
      const p = JSON.parse(readFileSync(pkgFile, 'utf8'));
      if (m?.name === 'pharos' && p?.name === 'pharos-mcpb') {
        return;
      }
    } catch {
      // Fall through to refusal
    }
  }

  throw new Error(
    `Refusing to overwrite non-empty directory that is not a Pharos MCPB stage: ${resolvedStage}`,
  );
}

function collectFilesRecursive(rootDir, currentDir = rootDir, out = []) {
  const entries = readdirSync(currentDir).sort((a, b) => a.localeCompare(b));
  for (const name of entries) {
    if (name === '.DS_Store') continue;
    const fullPath = join(currentDir, name);
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to package symlink inside MCPB bundle: ${fullPath}`);
    }
    if (stat.isDirectory()) {
      collectFilesRecursive(rootDir, fullPath, out);
    } else if (stat.isFile()) {
      const relPosix = relative(rootDir, fullPath).split(sep).join('/');
      out.push({ fullPath, relPosix, mode: stat.mode });
    }
  }
  return out;
}

/**
 * Creates a deterministic, cross-platform ZIP archive (.mcpb) using Node's built-in node:zlib.
 */
export function createDeterministicZip(sourceDir, outZipPath) {
  const files = collectFilesRecursive(sourceDir);
  files.sort((a, b) => (a.relPosix < b.relPosix ? -1 : a.relPosix > b.relPosix ? 1 : 0));

  if (files.length >= 0xffff) {
    throw new Error(`Too many files for standard ZIP archive: ${files.length}`);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.relPosix, 'utf8');
    const raw = readFileSync(file.fullPath);
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw) >>> 0;

    if (offset > 0xffffffff || raw.length > 0xffffffff || payload.length > 0xffffffff) {
      throw new Error(`Archive exceeds 32-bit ZIP limits at entry ${file.relPosix}`);
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    const isExecutable = Boolean(file.mode & 0o111);
    const unixMode = 0o100000 | (isExecutable ? 0o755 : 0o644);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Unix + ZIP 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  mkdirSync(dirname(outZipPath), { recursive: true });
  const archive = Buffer.concat([...localParts, centralDirBuf, eocd]);
  writeFileSync(outZipPath, archive);

  return { entryCount: files.length, archiveBytes: archive.length };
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
      if (pkgName === '@pharos/schema') {
        const top = segments[0];
        if (
          top === 'src' ||
          top === 'tsconfig.json' ||
          top === 'tsconfig.build.json' ||
          top === 'vitest.config.ts'
        ) {
          return false;
        }
      }
      return true;
    },
  });
}

/**
 * Stages @pharos/server's production dependency closure directly from the installed workspace
 * node_modules without spawning pnpm or touching the network. Conflicting transitive versions
 * are nested under their parent package's node_modules directory so resolution stays exact.
 */
export function stageProdDependencies(serverPkgDir, stageNodeModules) {
  mkdirSync(stageNodeModules, { recursive: true });
  const hoisted = new Map();

  function walk(pkgRealDir, targetPkgDir, ancestorRealDirs) {
    const pkg = JSON.parse(readFileSync(join(pkgRealDir, 'package.json'), 'utf8'));
    const requiredDeps = Object.keys(pkg.dependencies ?? {});
    const optionalDeps = [
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ];
    const seenNames = new Set();

    for (const [depName, isRequired] of [
      ...requiredDeps.map((n) => [n, true]),
      ...optionalDeps.map((n) => [n, false]),
    ]) {
      if (seenNames.has(depName)) continue;
      seenNames.add(depName);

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
        // Nest conflicting transitive version directly under the requiring package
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

  const realServerDir = realpathSync(serverPkgDir);
  walk(realServerDir, dirname(stageNodeModules), new Set([realServerDir]));
}

/**
 * Verifies a staged MCPB bundle in an isolated temporary directory (outside the repo's node_modules)
 * by launching server/mcp-stdio.js over stdio and asserting exact JSON-RPC tools/list output.
 */
export async function verifyStagedMcpbBundle(stageDir, expectedTools = EXPECTED_MCP_TOOLS) {
  for (const requiredRel of ['manifest.json', 'package.json', 'LICENSE', 'server/mcp-stdio.js']) {
    if (!existsSync(join(stageDir, requiredRel))) {
      throw new Error(`Staged MCPB bundle is missing required file: ${requiredRel}`);
    }
  }
  // Ensure zero symlinks exist in the staged tree
  collectFilesRecursive(stageDir);

  const verifyRoot = mkdtempSync(join(tmpdir(), 'pharos-mcpb-verify-'));
  const isolatedBundleDir = join(verifyRoot, 'bundle');
  const isolatedHomeDir = join(verifyRoot, 'home');

  let child = null;
  let childExited = Promise.resolve();

  try {
    cpSync(stageDir, isolatedBundleDir, { recursive: true });
    const entryPath = join(isolatedBundleDir, 'server', 'mcp-stdio.js');

    const toolNames = await new Promise((resolvePromise, rejectPromise) => {
      child = spawn(process.execPath, [entryPath], {
        cwd: verifyRoot,
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: verifyRoot,
          PHAROS_HOME: isolatedHomeDir,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      childExited = new Promise((resolveExit) => {
        child.once('exit', () => resolveExit());
      });

      let stdoutBuf = '';
      let stderrBuf = '';
      let settled = false;
      let initialized = false;

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.stdin.end();
        } catch {
          // ignore
        }
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGTERM');
        }
        if (err) rejectPromise(err);
        else resolvePromise(result);
      };

      const timer = setTimeout(() => {
        finish(
          new Error(
            `Timed out waiting for staged MCPB stdio response. stderr:\n${stderrBuf.trim()}`,
          ),
        );
      }, 15_000);

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk;
      });

      child.on('error', (err) => {
        finish(err);
      });

      child.on('exit', (code, signal) => {
        if (!settled) {
          finish(
            new Error(
              `Staged MCPB process exited early (code=${String(code)}, signal=${String(signal)}). stderr:\n${stderrBuf.trim()}`,
            ),
          );
        }
      });

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        let nlIdx = stdoutBuf.indexOf('\n');
        while (nlIdx >= 0) {
          const line = stdoutBuf.slice(0, nlIdx).trim();
          stdoutBuf = stdoutBuf.slice(nlIdx + 1);
          nlIdx = stdoutBuf.indexOf('\n');
          if (!line) continue;

          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            finish(new Error(`Non-JSON output polluted MCP stdio stdout: ${line}`));
            return;
          }

          if (msg.id === 1 && !initialized) {
            if (msg.error) {
              finish(new Error(`MCP initialize error: ${JSON.stringify(msg.error)}`));
              return;
            }
            initialized = true;
            child.stdin.write(
              `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
            );
            child.stdin.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`,
            );
          } else if (msg.id === 2) {
            if (msg.error) {
              finish(new Error(`MCP tools/list error: ${JSON.stringify(msg.error)}`));
              return;
            }
            const names = Array.isArray(msg.result?.tools)
              ? msg.result.tools.map((t) => t.name)
              : [];
            finish(null, names);
            return;
          }
        }
      });

      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'pharos-mcpb-verifier', version: '1.0.0' },
          },
        })}\n`,
      );
    });

    if (
      toolNames.length !== expectedTools.length ||
      toolNames.some((name, idx) => name !== expectedTools[idx])
    ) {
      throw new Error(
        `Staged MCPB tools/list mismatch. Expected [${expectedTools.join(', ')}], got [${toolNames.join(', ')}].`,
      );
    }

    return toolNames;
  } finally {
    if (child && child.exitCode === null) {
      await Promise.race([
        childExited,
        new Promise((r) => setTimeout(r, 2000)).then(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }),
      ]);
    }
    rmSync(verifyRoot, { recursive: true, force: true });
  }
}

/**
 * Stages a self-contained Claude Desktop .mcpb bundle, verifies stdio 8-tool launch,
 * and writes the deterministic .mcpb ZIP archive.
 */
export async function buildMcpbBundle(options = {}) {
  const rootDir = resolve(options.rootDir ?? REPO_ROOT);
  const manifestPath = join(rootDir, 'mcpb', 'manifest.json');
  const serverPkgDir = join(rootDir, 'apps', 'server');
  const serverPkgPath = join(serverPkgDir, 'package.json');
  const licensePath = join(rootDir, 'LICENSE');

  const manifest = validateMcpbManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const serverPkg = JSON.parse(readFileSync(serverPkgPath, 'utf8'));
  if (manifest.version !== serverPkg.version) {
    throw new Error(
      `Version mismatch: mcpb/manifest.json (${manifest.version}) != apps/server/package.json (${serverPkg.version}).`,
    );
  }

  const serverDistDir = join(serverPkgDir, 'dist');
  const schemaDistEntry = join(rootDir, 'packages', 'schema', 'dist', 'index.js');
  for (const requiredFile of STDIO_SERVER_FILES) {
    if (!existsSync(join(serverDistDir, requiredFile))) {
      throw new Error(
        `Compiled server output missing (${requiredFile}). Run "pnpm build" before building the .mcpb bundle.`,
      );
    }
  }
  if (!existsSync(schemaDistEntry)) {
    throw new Error(
      'Compiled @pharos/schema dist output missing. Run "pnpm build" before building the .mcpb bundle.',
    );
  }

  const outDir = resolve(options.outDir ?? join(rootDir, 'dist', 'mcpb'));
  const stageDir = resolve(options.stageDir ?? join(outDir, 'stage'));
  const outputFile = resolve(options.outputFile ?? join(outDir, `pharos-${manifest.version}.mcpb`));

  assertSafeStageDir(stageDir, rootDir);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(join(stageDir, 'server'), { recursive: true });

  // Copy only the stdio runtime modules (omitting HTTP, CLI, seed, and source maps)
  for (const file of STDIO_SERVER_FILES) {
    cpSync(join(serverDistDir, file), join(stageDir, 'server', file));
  }
  chmodSync(join(stageDir, 'server', 'mcp-stdio.js'), 0o755);

  // Copy production dependency closure directly from workspace node_modules (zero network / pnpm spawn)
  stageProdDependencies(serverPkgDir, join(stageDir, 'node_modules'));

  // Write bundle root metadata & license
  writeFileSync(
    join(stageDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'pharos-mcpb',
        version: manifest.version,
        private: true,
        type: 'module',
        license: manifest.license,
        engines: {
          node: '^22.13.0 || ^24.0.0 || >=26.0.0',
        },
      },
      null,
      2,
    )}\n`,
  );
  cpSync(manifestPath, join(stageDir, 'manifest.json'));
  if (existsSync(licensePath)) {
    cpSync(licensePath, join(stageDir, 'LICENSE'));
  }

  const expectedTools = manifest.tools.map((t) => t.name);
  let verifiedTools = null;
  if (options.verify !== false) {
    verifiedTools = await verifyStagedMcpbBundle(stageDir, expectedTools);
  }

  const { entryCount, archiveBytes } = createDeterministicZip(stageDir, outputFile);

  return {
    manifest,
    stageDir,
    outputFile,
    entryCount,
    archiveBytes,
    verifiedTools,
  };
}

export function parseBuildArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-verify') {
      opts.verify = false;
    } else if (arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --out.');
      }
      opts.outputFile = value;
      i += 1;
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
    opts = parseBuildArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[mcpb] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (opts.help) {
    console.log(
      [
        'Usage: node scripts/build-mcpb.mjs [options]',
        '',
        'Options:',
        '  --out <path>        Output .mcpb archive path (default: dist/mcpb/pharos-<version>.mcpb)',
        '  --stage-dir <path>  Staging directory (default: dist/mcpb/stage)',
        '  --no-verify         Skip stdio 8-tool verification of the staged bundle',
      ].join('\n'),
    );
    process.exit(0);
  }

  buildMcpbBundle(opts)
    .then((result) => {
      const sizeKb = (result.archiveBytes / 1024).toFixed(1);
      console.log(`[mcpb] staged bundle:  ${result.stageDir}`);
      console.log(
        `[mcpb] archive built:  ${result.outputFile} (${sizeKb} KB, ${result.entryCount} files)`,
      );
      if (result.verifiedTools) {
        console.log(
          `[mcpb] stdio verified: ${result.verifiedTools.length} tools (${result.verifiedTools.join(', ')})`,
        );
      }
    })
    .catch((err) => {
      console.error(`[mcpb] build failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
