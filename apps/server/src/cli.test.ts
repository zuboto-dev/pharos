import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MCP_TOOL_NAMES } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { CliUsageError, inspectWorkspaceStatus, parseCliArgs, runCli, type CliIo } from './cli.js';
import { PharosStore } from './db.js';
import { readServerPackageVersion } from './http.js';
import { startPharosServer } from './index.js';
import { resolvePharosPaths } from './paths.js';
import { createDemoSeed } from './seed.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pharos-cli-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createCaptureIo(): { io: CliIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  };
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('parseCliArgs', () => {
  it('defaults to start when invoked with no command or only start flags', () => {
    expect(parseCliArgs([])).toEqual({ command: 'start' });
    expect(parseCliArgs(['start'])).toEqual({ command: 'start' });
    expect(parseCliArgs(['--port', '4410', '--host', '0.0.0.0', '--no-seed'])).toEqual({
      command: 'start',
      port: 4410,
      host: '0.0.0.0',
      seed: false,
    });
    expect(
      parseCliArgs([
        'start',
        '-p',
        '0',
        '-H',
        '127.0.0.1',
        '--home=/tmp/pharos-custom',
        '--no-seed',
      ]),
    ).toEqual({
      command: 'start',
      port: 0,
      host: '127.0.0.1',
      homeDir: '/tmp/pharos-custom',
      seed: false,
    });
  });

  it('parses mcp, status, backup, backups, restore, help, and version commands', () => {
    expect(parseCliArgs(['mcp'])).toEqual({ command: 'mcp' });
    expect(parseCliArgs(['mcp', '--home', '/tmp/ws'])).toEqual({
      command: 'mcp',
      homeDir: '/tmp/ws',
    });
    expect(parseCliArgs(['status', '--home=/tmp/ws'])).toEqual({
      command: 'status',
      homeDir: '/tmp/ws',
    });
    expect(parseCliArgs(['backup'])).toEqual({ command: 'backup' });
    expect(parseCliArgs(['backups', '--home', '/tmp/ws'])).toEqual({
      command: 'backups',
      homeDir: '/tmp/ws',
    });
    expect(parseCliArgs(['restore', 'snap.db', '--home', '/tmp/ws'])).toEqual({
      command: 'restore',
      file: 'snap.db',
      homeDir: '/tmp/ws',
    });
    expect(parseCliArgs(['restore', '--home', '/tmp/ws', '--', '-dash-snap.db'])).toEqual({
      command: 'restore',
      file: '-dash-snap.db',
      homeDir: '/tmp/ws',
    });

    for (const args of [['--help'], ['-h'], ['help'], ['start', '--help'], ['mcp', '-h']]) {
      expect(parseCliArgs(args)).toEqual({ command: 'help' });
    }
    for (const args of [['--version'], ['-v'], ['-V'], ['version']]) {
      expect(parseCliArgs(args)).toEqual({ command: 'version' });
    }
  });

  it('throws CliUsageError on invalid commands, options, ports, or missing arguments', () => {
    const invalidCases: string[][] = [
      ['deploy'],
      ['start', '--unknown'],
      ['start', '--port'],
      ['start', '--port', 'abc'],
      ['start', '--port', '-1'],
      ['start', '--port', '65536'],
      ['start', '--port', '4310.5'],
      ['start', '--host'],
      ['start', '--no-seed=true'],
      ['status', '--port', '4310'],
      ['mcp', '--host', '127.0.0.1'],
      ['backup', '--no-seed'],
      ['restore'],
      ['restore', 'a.db', 'b.db'],
      ['status', 'extra-arg'],
      ['mcp', '--home'],
      ['mcp', '--home=--bad'],
    ];
    for (const args of invalidCases) {
      if (args[1] === '--home=--bad') {
        // Inline `--home=--bad` is a valid literal path value
        expect(parseCliArgs(args)).toEqual({ command: 'mcp', homeDir: '--bad' });
        continue;
      }
      expect(() => parseCliArgs(args), `expected error for ${args.join(' ')}`).toThrow(
        CliUsageError,
      );
    }
  });
});

describe('resolvePharosPaths defensive home handling', () => {
  it('ignores blank or unexpanded MCPB template placeholders and expands ~ / ${HOME}', () => {
    const prev = process.env['PHAROS_HOME'];
    try {
      process.env['PHAROS_HOME'] = '${user_config.pharos_home}';
      expect(resolvePharosPaths().homeDir).toBe(join(homedir(), '.pharos-v2'));

      process.env['PHAROS_HOME'] = '   ';
      expect(resolvePharosPaths().homeDir).toBe(join(homedir(), '.pharos-v2'));

      expect(resolvePharosPaths('~/pharos-tilde-test').homeDir).toBe(
        join(homedir(), 'pharos-tilde-test'),
      );
      expect(resolvePharosPaths('${HOME}/pharos-env-test').homeDir).toBe(
        join(homedir(), 'pharos-env-test'),
      );
    } finally {
      if (prev === undefined) delete process.env['PHAROS_HOME'];
      else process.env['PHAROS_HOME'] = prev;
    }
  });
});

describe('CLI commands (--help, --version, status, backup, backups, restore)', () => {
  it('prints usage for --help, version for --version, and exits 1 on bad usage', async () => {
    const helpCap = createCaptureIo();
    expect(await runCli(['--help'], helpCap.io)).toBe(0);
    expect(helpCap.stderr).toEqual([]);
    const helpText = helpCap.stdout.join('\n');
    expect(helpText).toContain('pharos [start]');
    expect(helpText).toContain('pharos setup');
    expect(helpText).toContain('pharos mcp');
    expect(helpText).toContain('pharos status');
    expect(helpText).toContain('pharos backup');
    expect(helpText).toContain('pharos restore');
    expect(helpText).toContain('pnpm pharos setup');
    expect(helpText).toContain('pnpm pharos --no-seed');
    expect(helpText).not.toContain('npx pharos');

    const verCap = createCaptureIo();
    expect(await runCli(['--version'], verCap.io)).toBe(0);
    expect(verCap.stderr).toEqual([]);
    expect(verCap.stdout.join('\n')).toContain(readServerPackageVersion());

    const errCap = createCaptureIo();
    expect(await runCli(['bogus-cmd'], errCap.io)).toBe(1);
    expect(errCap.stdout).toEqual([]);
    expect(errCap.stderr.join('\n')).toContain('Unknown command');
  });

  it('reports status read-only without creating missing directories or databases', async () => {
    const root = makeTempDir();
    const uninitializedHome = join(root, 'never-created');
    const cap = createCaptureIo();

    expect(await runCli(['status', '--home', uninitializedHome], cap.io)).toBe(0);
    expect(existsSync(uninitializedHome)).toBe(false);
    expect(cap.stderr).toEqual([]);
    const out = cap.stdout.join('\n');
    expect(out).toContain(uninitializedHome);
    expect(out).toContain('not created yet');
    expect(out).toContain('Projects:   0');
    expect(out).toContain('Backups:    0');

    // `backups` also stays read-only on an uninitialized workspace
    const backupsCap = createCaptureIo();
    expect(await runCli(['backups', '--home', uninitializedHome], backupsCap.io)).toBe(0);
    expect(existsSync(uninitializedHome)).toBe(false);
    expect(backupsCap.stdout.join('\n')).toContain('No backups found');

    // `backup` refuses to initialize an empty workspace and exits 1
    const backupCap = createCaptureIo();
    expect(await runCli(['backup', '--home', uninitializedHome], backupCap.io)).toBe(1);
    expect(existsSync(uninitializedHome)).toBe(false);
    expect(backupCap.stderr.join('\n')).toContain('No Pharos database found');
  });

  it('supports status, backup, backups, and restore round-trip on a populated workspace', async () => {
    const home = makeTempDir();
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const initialProjectCount = store.countProjects();
    const initialDocCount = store.getWorkspace().documents.length;
    const initialItemCount = store.getWorkspace().items.length;
    store.close();

    // 1. Create backup via CLI
    const backupCap = createCaptureIo();
    expect(await runCli(['backup', '--home', home], backupCap.io)).toBe(0);
    const backupMatch = backupCap.stdout[0]?.match(/^Backup saved:\s+(.+)$/);
    expect(backupMatch?.[1]).toBeTruthy();
    const backupPath = backupMatch![1]!;
    expect(existsSync(backupPath)).toBe(true);

    // 2. List backups via CLI
    const listCap = createCaptureIo();
    expect(await runCli(['backups', '--home', home], listCap.io)).toBe(0);
    expect(listCap.stdout).toContain(backupPath);

    // 3. Status reflects exact workspace metrics
    const statusInfo = inspectWorkspaceStatus(home);
    expect(statusInfo.dbExists).toBe(true);
    expect(statusInfo.dbSizeBytes).toBeGreaterThan(0);
    expect(statusInfo.projects).toBe(initialProjectCount);
    expect(statusInfo.documents).toBe(initialDocCount);
    expect(statusInfo.items).toBe(initialItemCount);
    expect(statusInfo.backups).toBe(1);

    const statusCap = createCaptureIo();
    expect(await runCli(['status', '--home', home], statusCap.io)).toBe(0);
    expect(statusCap.stdout.join('\n')).toContain(`Projects:   ${initialProjectCount}`);
    expect(statusCap.stdout.join('\n')).toContain(`Reports:    ${initialDocCount}`);
    expect(statusCap.stdout.join('\n')).toContain(`Tasks:      ${initialItemCount}`);

    // 4. Mutate workspace, then restore from the earlier backup
    const mutateStore = new PharosStore(home);
    mutateStore.upsertProgress({
      project: {
        id: 'prj_cli_temp',
        name: 'Temporary CLI Test Project',
        category: 'Engineering',
        summary: 'Created after backup to confirm restore rolls it back.',
        goal: 'Verify snapshot restore.',
        status: 'on_track',
      },
    });
    expect(mutateStore.countProjects()).toBe(initialProjectCount + 1);
    mutateStore.close();

    const restoreCap = createCaptureIo();
    expect(await runCli(['restore', backupPath, '--home', home], restoreCap.io)).toBe(0);
    expect(restoreCap.stdout.join('\n')).toContain('Restored database from:');
    expect(restoreCap.stdout.join('\n')).toContain('Previous database saved at:');

    const afterRestore = inspectWorkspaceStatus(home);
    expect(afterRestore.projects).toBe(initialProjectCount);
    expect(afterRestore.backups).toBeGreaterThanOrEqual(2);

    // 5. Missing restore file exits cleanly with code 1
    const missingCap = createCaptureIo();
    expect(
      await runCli(['restore', join(home, 'does-not-exist.db'), '--home', home], missingCap.io),
    ).toBe(1);
    expect(missingCap.stderr.join('\n')).toContain('Backup file not found');
  });
});

describe('startPharosServer & pharos mcp stdio integration', () => {
  it('boots HTTP + /mcp server cleanly with explicit options and env settings', async () => {
    const home = makeTempDir();
    const logs: string[] = [];
    const started = await startPharosServer({
      port: 0,
      host: '127.0.0.1',
      homeDir: home,
      seed: false,
      envLabel: 'TEST',
      registerSignalHandlers: false,
      logger: {
        log: (msg?: unknown) => logs.push(String(msg ?? '')),
        warn: (msg?: unknown) => logs.push(String(msg ?? '')),
      },
    });

    try {
      const res = await fetch(`${started.info.url}/api/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        toolCount: number;
        envLabel?: string;
        homeDir: string;
      };
      expect(body.ok).toBe(true);
      expect(body.toolCount).toBe(7);
      expect(body.envLabel).toBe('TEST');
      expect(body.homeDir).toBe(home);
      expect(logs.some((l) => l.includes('mcp http:'))).toBe(true);
      expect(logs.some((l) => l.includes('pnpm pharos setup') && l.includes('Antigravity'))).toBe(
        true,
      );
      expect(logs.join('\n')).not.toContain('npx pharos');
    } finally {
      await started.close();
    }
  });

  it('runs `pharos mcp` over stdio with zero stdout pollution and exposes exact 7 tools', async () => {
    const home = makeTempDir();
    const seedStore = new PharosStore(home);
    const seed = createDemoSeed();
    seedStore.seedIfEmpty(seed.workspace, seed.starterFiles);
    seedStore.close();

    const builtCli = resolve(__dirname, '../dist/cli.js');
    const useBuiltDist = existsSync(builtCli);
    const transport = new StdioClientTransport(
      useBuiltDist
        ? {
            command: process.execPath,
            args: [builtCli, 'mcp', '--home', home],
          }
        : {
            command: process.execPath,
            args: [
              '--conditions=development',
              '--import',
              'tsx',
              resolve(__dirname, 'cli.ts'),
              'mcp',
              '--home',
              home,
            ],
          },
    );
    const client = new Client({ name: 'pharos-cli-mcp-test', version: '1.0.0' });

    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

      const listRes = await client.callTool({ name: 'list_projects', arguments: {} });
      expect(listRes.isError).toBeFalsy();
      const firstBlock = (listRes.content as Array<{ type: string; text?: string }>)[0];
      const payload = JSON.parse(firstBlock?.text ?? '{}') as { count?: number };
      expect(payload.count).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });
});

describe('Claude Desktop .mcpb manifest and packager', () => {
  it('validates mcpb/manifest.json against the exact 7-tool Node 22.13+ schema', async () => {
    const buildScriptPath = join(repoRoot, 'scripts', 'build-mcpb.mjs');
    const manifestPath = join(repoRoot, 'mcpb', 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      manifest_version: string;
      version: string;
      license: string;
      server: { type: string; entry_point: string; mcp_config: { env?: Record<string, string> } };
      user_config?: Record<string, { type: string; required?: boolean }>;
      tools: Array<{ name: string; description: string }>;
    };

    const mod = (await import(pathToFileURL(buildScriptPath).href)) as {
      validateMcpbManifest: (m: unknown, expectedTools?: readonly string[]) => unknown;
    };

    expect(() => mod.validateMcpbManifest(manifest, [...MCP_TOOL_NAMES])).not.toThrow();
    expect(manifest.version).toBe(readServerPackageVersion());
    expect(manifest.license).toBe('Apache-2.0');
    expect(manifest.server.entry_point).toBe('server/mcp-stdio.js');
    expect(manifest.user_config?.['pharos_home']?.type).toBe('directory');
    expect(manifest.user_config?.['pharos_home']?.required).toBe(false);
    expect(manifest.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

    expect(() =>
      mod.validateMcpbManifest({ ...manifest, tools: manifest.tools.slice(0, 6) }, [
        ...MCP_TOOL_NAMES,
      ]),
    ).toThrow(/tools mismatch/i);
  });

  it('refuses unsafe --stage-dir targets and missing build option values', async () => {
    const buildScriptPath = join(repoRoot, 'scripts', 'build-mcpb.mjs');
    const mod = (await import(pathToFileURL(buildScriptPath).href)) as {
      assertSafeStageDir: (stageDir: string, rootDir?: string) => void;
      parseBuildArgs: (argv: string[]) => Record<string, unknown>;
    };

    expect(() => mod.assertSafeStageDir(repoRoot, repoRoot)).toThrow(/repository root/i);
    expect(() => mod.assertSafeStageDir(dirname(repoRoot), repoRoot)).toThrow(/repository root/i);
    expect(() => mod.assertSafeStageDir(homedir(), repoRoot)).toThrow(/home or temp root/i);
    expect(() => mod.assertSafeStageDir(tmpdir(), repoRoot)).toThrow(/home or temp root/i);

    const unrelatedDir = makeTempDir('pharos-unrelated-stage-');
    writeFileSync(join(unrelatedDir, 'notes.txt'), 'keep me');
    expect(() => mod.assertSafeStageDir(unrelatedDir, repoRoot)).toThrow(/non-empty directory/i);

    expect(() => mod.parseBuildArgs(['--out'])).toThrow(/Missing value for --out/);
    expect(() => mod.parseBuildArgs(['--stage-dir'])).toThrow(/Missing value for --stage-dir/);
  });

  it('builds a self-contained staged bundle + .mcpb ZIP archive verified over isolated stdio', () => {
    const workDir = makeTempDir('pharos-mcpb-test-');
    const stageDir = join(workDir, 'stage');
    const outFile = join(workDir, 'pharos-test.mcpb');
    const buildScriptPath = join(repoRoot, 'scripts', 'build-mcpb.mjs');

    const stdout = execFileSync(
      process.execPath,
      [buildScriptPath, '--stage-dir', stageDir, '--out', outFile],
      {
        cwd: repoRoot,
        encoding: 'utf8',
      },
    );

    expect(stdout).toContain('stdio verified: 7 tools');
    expect(existsSync(outFile)).toBe(true);
    expect(existsSync(join(stageDir, 'manifest.json'))).toBe(true);
    expect(existsSync(join(stageDir, 'package.json'))).toBe(true);
    expect(existsSync(join(stageDir, 'LICENSE'))).toBe(true);
    expect(existsSync(join(stageDir, 'server', 'mcp-stdio.js'))).toBe(true);
    expect(existsSync(join(stageDir, 'server', 'http.js'))).toBe(false);
    expect(existsSync(join(stageDir, 'server', 'seed.js'))).toBe(false);

    // Confirm ZIP magic bytes (PK\x03\x04) and zero symlinks inside staged bundle
    const zipHead = readFileSync(outFile).subarray(0, 4);
    expect(zipHead.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    assertNoSymlinks(stageDir);
  }, 30_000);
});

describe('pharos check <report.html> CLI visual gate', () => {
  it('validates reports locally via `pharos check <report.html>` without touching SQLite', async () => {
    const dir = makeTempDir('pharos-check-');
    const cleanPath = join(dir, 'clean.html');
    writeFileSync(
      cleanPath,
      `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Release Brief</title></head>
<body><main class="page pharos-editorial">
  <h1>Storage shrunk 87% after removing persisted bridges</h1>
  <p class="lead">Every revision now stores lean authored markup while serving live interactive charts.</p>
  <figure data-pharos-chart="bar">
    <script type="application/json">{
      "title": "Stored bytes per revision",
      "orientation": "horizontal",
      "suffix": " KB",
      "items": [
        { "label": "Before Wave 2", "value": 185 },
        { "label": "After Wave 2", "value": 20, "tone": "accent" }
      ],
      "sources": [{ "fileId": "file_bench_1", "label": "Payload Audit" }]
    }</script>
    <figcaption>FIG. 1 · Revision storage drop</figcaption>
  </figure>
</main></body></html>`,
    );

    const parsed = parseCliArgs([
      'check',
      cleanPath,
      '--takeaway',
      'Storage dropped 87% across multi-revision reports.',
      '--strict',
      '--json',
    ]);
    expect(parsed).toEqual({
      command: 'check',
      file: cleanPath,
      takeaway: 'Storage dropped 87% across multi-revision reports.',
      strict: true,
      json: true,
    });
    expect(() => parseCliArgs(['check'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['check', cleanPath, '--home', dir])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['check', cleanPath, '--kind', 'plan'])).toThrow(CliUsageError);

    const passIo = createCaptureIo();
    const passCode = await runCli(
      ['check', cleanPath, '--takeaway', 'Storage dropped 87% across multi-revision reports.', '--strict', '--json'],
      passIo.io,
    );
    expect(passCode).toBe(0);
    const report = JSON.parse(passIo.stdout.join('\n')) as {
      ok: boolean;
      chartCount: number;
      warnings: string[];
      references: { fileIds: string[] };
    };
    expect(report.ok).toBe(true);
    expect(report.chartCount).toBe(1);
    expect(report.warnings).toEqual([]);
    expect(report.references.fileIds).toContain('file_bench_1');

    // Warning-only report passes by default (exit 0) and fails under --strict (exit 1)
    const warnPath = join(dir, 'warn.html');
    writeFileSync(warnPath, '<main><h1>Plain prose only</h1><p>No visuals yet.</p></main>');
    const warnDefaultIo = createCaptureIo();
    expect(await runCli(['check', warnPath], warnDefaultIo.io)).toBe(0);
    expect(warnDefaultIo.stdout.join('\n')).toContain('[PASS]');
    expect(warnDefaultIo.stdout.join('\n')).toContain('warn:');

    const warnStrictIo = createCaptureIo();
    expect(await runCli(['check', warnPath, '--strict'], warnStrictIo.io)).toBe(1);
    expect(warnStrictIo.stdout.join('\n')).toContain('[FAIL]');

    // Forbidden slideshow or unsafe HTML fails immediately (exit 1)
    const badPath = join(dir, 'slideshow.html');
    writeFileSync(
      badPath,
      '<main><h1>Blocked</h1><figure data-pharos-motion="walkthrough">{"scenes":[{"title":"S1","body":"B1"}]}</figure></main>',
    );
    const badIo = createCaptureIo();
    expect(await runCli(['check', badPath, '--json'], badIo.io)).toBe(1);
    const badJson = JSON.parse(badIo.stdout.join('\n')) as { ok: boolean; stage: string; errors: string[] };
    expect(badJson.ok).toBe(false);
    expect(badJson.errors.join(' ')).toMatch(/slideshow|motion/i);

    // Missing file exits 1 cleanly
    const missingIo = createCaptureIo();
    expect(await runCli(['check', join(dir, 'nope.html')], missingIo.io)).toBe(1);
    expect(missingIo.stdout.join('\n')).toContain('not found');
  });
});
