import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { CliUsageError, parseCliArgs } from './cli.js';
import {
  formatShellNodeCommand,
  hasUnmanagedCodexPharosEntry,
  inspectLocalAgentSetup,
  isCaseFoldedAlias,
  resolveBundledSkillDir,
  runSetupCommand,
  syncClaudeSessionHook,
  validateWorkspaceProjectId,
} from './setup.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const skillDir = resolve(__dirname, '../../../skills/pharos-reporter');

const tempDirs: string[] = [];
function makeTempDir(prefix = 'pharos-setup-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('pharos setup CLI parser', () => {
  it('parses setup flags cleanly including --token-env', () => {
    expect(parseCliArgs(['setup'])).toEqual({ command: 'setup' });
    expect(
      parseCliArgs([
        'setup',
        '--agent',
        'antigravity,claude',
        '--url',
        'https://pharos.example.com/mcp',
        '--token-env',
        'PHAROS_AUTH_TOKEN',
        '--project',
        'prj_demo',
        '--dir',
        '/tmp/work',
        '--no-hook',
        '--dry-run',
      ]),
    ).toEqual({
      command: 'setup',
      agents: ['antigravity', 'claude'],
      url: 'https://pharos.example.com/mcp',
      tokenEnv: 'PHAROS_AUTH_TOKEN',
      projectId: 'prj_demo',
      projectDir: '/tmp/work',
      includeHook: false,
      dryRun: true,
    });
    expect(parseCliArgs(['setup', '--agent=all', '--uninstall'])).toEqual({
      command: 'setup',
      agents: ['antigravity', 'claude', 'codex', 'cursor'],
      uninstall: true,
    });
  });

  it('rejects invalid setup flags and combinations', () => {
    expect(() => parseCliArgs(['setup', '--agent', 'unknown'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['setup', '--dir', '/tmp/work'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['setup', '--home', '/tmp/ws'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['start', '--agent', 'claude'])).toThrow(CliUsageError);
  });
});

describe('runSetupCommand', () => {
  it('installs Antigravity plugin, preserves existing remote MCP config, and runs PostToolUse hook safely (including malformed stdin)', () => {
    const fakeHome = makeTempDir();
    const geminiCfgDir = join(fakeHome, '.gemini', 'config');
    mkdirSync(geminiCfgDir, { recursive: true });
    const mcpPath = join(geminiCfgDir, 'mcp_config.json');
    const existingMcp = {
      mcpServers: {
        pharos: {
          url: 'https://pharos.example.internal/mcp',
          headers: { Authorization: 'Bearer existing-secret-token' },
        },
      },
    };
    writeFileSync(mcpPath, JSON.stringify(existingMcp, null, 2));

    const out: string[] = [];
    const res = runSetupCommand({
      userHome: fakeHome,
      skillSourceDir: skillDir,
      writeOut: (l) => out.push(l),
    });

    expect(res.detectedClients).toEqual(['antigravity']);
    const pluginDir = join(geminiCfgDir, 'plugins', 'pharos');
    expect(existsSync(join(pluginDir, 'plugin.json'))).toBe(true);
    expect(existsSync(join(pluginDir, 'rules', 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(pluginDir, 'skills', 'pharos-reporter', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(pluginDir, 'skills', 'pharos-reporter', '.pharos-managed'))).toBe(true);
    expect(existsSync(join(pluginDir, 'hooks.json'))).toBe(true);

    // Existing remote MCP URL + token stay untouched
    expect(JSON.parse(readFileSync(mcpPath, 'utf8'))).toEqual(existingMcp);
    expect(out.join('\n')).not.toContain('existing-secret-token');
    expect(out.join('\n')).toContain('pnpm pharos');
    expect(out.join('\n')).not.toContain('npx pharos');

    // Updating --url within the SAME origin preserves existing Authorization header
    runSetupCommand({
      userHome: fakeHome,
      skillSourceDir: skillDir,
      url: 'https://pharos.example.internal/v2/mcp',
    });
    const sameOriginMcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
    expect(sameOriginMcp.mcpServers.pharos).toEqual({
      url: 'https://pharos.example.internal/v2/mcp',
      headers: { Authorization: 'Bearer existing-secret-token' },
    });
    expect(existsSync(`${mcpPath}.pre-pharos.bak`)).toBe(true);

    // Updating --url to a DIFFERENT origin clears old credentials instead of carrying them to the new host (H6)
    runSetupCommand({
      userHome: fakeHome,
      skillSourceDir: skillDir,
      url: 'https://pharos-v2.example.internal/mcp',
    });
    const crossOriginMcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
    expect(crossOriginMcp.mcpServers.pharos).toEqual({
      url: 'https://pharos-v2.example.internal/mcp',
    });

    // Execute hook against report-like file, ignored files, and malformed stdin
    const hookScript = join(pluginDir, 'hooks', 'report-nudge.mjs');
    const nudgeOut = execFileSync(process.execPath, [hookScript], {
      input: JSON.stringify({
        toolCall: { name: 'write_file', args: { Path: '/work/proj/RESEARCH_REPORT.md' } },
      }),
      encoding: 'utf8',
    });
    expect(JSON.parse(nudgeOut).overwriteResult).toContain('pharos:publish_document');

    for (const ignoredPath of [
      '/work/proj/README.md',
      '/work/proj/src/index.ts',
      '/work/proj/.gemini/antigravity/plan.md',
      '/work/proj/site/docs-src/report-guide.md',
    ]) {
      const silentOut = execFileSync(process.execPath, [hookScript], {
        input: JSON.stringify({
          toolCall: { name: 'write_file', args: { Path: ignoredPath } },
        }),
        encoding: 'utf8',
      });
      expect(JSON.parse(silentOut)).toEqual({});
    }

    // Hook fails open on malformed or empty stdin
    for (const badInput of ['', '{not valid json', 'null']) {
      const badOut = execFileSync(process.execPath, [hookScript], {
        input: badInput,
        encoding: 'utf8',
      });
      expect(JSON.parse(badOut)).toEqual({});
    }
  });

  it('installs idempotently across all clients (including Codex TOML MCP), keeps unrelated keys & 0600 perms, and uninstalls cleanly', () => {
    const fakeHome = makeTempDir();
    const workspace = makeTempDir('pharos-ws-');
    mkdirSync(join(fakeHome, '.gemini'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    mkdirSync(join(fakeHome, '.cursor'), { recursive: true });

    const claudeMd = join(fakeHome, '.claude', 'CLAUDE.md');
    writeFileSync(claudeMd, '# Personal instructions\nKeep timezone Central.\n');

    const claudeJsonPath = join(fakeHome, '.claude.json');
    writeFileSync(
      claudeJsonPath,
      JSON.stringify({ numStartups: 42, theme: 'dark', mcpServers: { other: { url: 'http://localhost:9999' } } }, null, 2),
    );

    const codexTomlPath = join(fakeHome, '.codex', 'config.toml');
    writeFileSync(codexTomlPath, 'model = "gpt-5"\n');

    // Dry-run makes zero mutations
    const dryRes = runSetupCommand({
      userHome: fakeHome,
      skillSourceDir: skillDir,
      projectId: 'prj_tech_poc',
      projectDir: workspace,
      dryRun: true,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(existsSync(join(fakeHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);
    expect(existsSync(join(workspace, 'AGENTS.md'))).toBe(false);

    // Real install via --token-env (no secret in argv)
    const out: string[] = [];
    runSetupCommand({
      userHome: fakeHome,
      skillSourceDir: skillDir,
      url: 'https://pharos.example.com/mcp',
      tokenEnv: 'TEST_PHAROS_TOKEN',
      env: { TEST_PHAROS_TOKEN: 'super-secret-env-token' },
      projectId: 'prj_tech_poc',
      projectDir: workspace,
      writeOut: (l) => out.push(l),
    });

    expect(out.join('\n')).not.toContain('super-secret-env-token');

    // Unrelated ~/.claude.json keys and other MCP servers preserved + backup created + 0600 perms
    const claudeJson = JSON.parse(readFileSync(claudeJsonPath, 'utf8'));
    expect(claudeJson.numStartups).toBe(42);
    expect(claudeJson.theme).toBe('dark');
    expect(claudeJson.mcpServers.other).toEqual({ url: 'http://localhost:9999' });
    expect(claudeJson.mcpServers.pharos).toEqual({
      type: 'http',
      url: 'https://pharos.example.com/mcp',
      headers: { Authorization: 'Bearer super-secret-env-token' },
    });
    expect(existsSync(`${claudeJsonPath}.pre-pharos.bak`)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(claudeJsonPath).mode & 0o777).toBe(0o600);
      expect(statSync(codexTomlPath).mode & 0o777).toBe(0o600);
    }

    // Codex config.toml received managed [mcp_servers.pharos] + http_headers while preserving model
    const codexToml = readFileSync(codexTomlPath, 'utf8');
    expect(codexToml).toContain('model = "gpt-5"');
    expect(codexToml).toContain('[mcp_servers.pharos]');
    expect(codexToml).toContain('url = "https://pharos.example.com/mcp"');
    expect(codexToml).toContain('Authorization = "Bearer super-secret-env-token"');

    // Running setup a second time is idempotent
    const secondRun = runSetupCommand({
      userHome: fakeHome,
      skillSourceDir: skillDir,
      projectId: 'prj_tech_poc',
      projectDir: workspace,
    });
    expect(
      secondRun.actions.find((a) => a.path === claudeMd)?.action,
    ).toBe('preserve');
    expect(
      secondRun.actions.find((a) => a.path === codexTomlPath)?.action,
    ).toBe('preserve');
    expect(
      secondRun.actions.find((a) => a.path === join(workspace, 'AGENTS.md'))?.action,
    ).toBe('preserve');

    // Uninstalling ONLY codex keeps shared ~/.agents/skills/pharos-reporter because Cursor still uses it
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      uninstall: true,
    });
    expect(existsSync(join(fakeHome, '.agents', 'skills', 'pharos-reporter', 'SKILL.md'))).toBe(true);

    // Uninstalling remaining clients removes shared skill, reports preserved MCP configs, keeps personal rules
    const uninstallRes = runSetupCommand({
      userHome: fakeHome,
      projectId: 'prj_tech_poc',
      projectDir: workspace,
      uninstall: true,
    });

    expect(existsSync(join(fakeHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);
    expect(existsSync(join(fakeHome, '.claude', 'skills', 'pharos-reporter'))).toBe(false);
    expect(existsSync(join(fakeHome, '.agents', 'skills', 'pharos-reporter'))).toBe(false);
    expect(existsSync(join(fakeHome, '.cursor', 'rules', 'pharos.mdc'))).toBe(false);

    // All preserved MCP configs are explicitly reported and left intact
    expect(uninstallRes.actions.some((a) => a.path === claudeJsonPath && a.action === 'preserve')).toBe(true);
    expect(uninstallRes.actions.some((a) => a.path === codexTomlPath && a.action === 'preserve')).toBe(true);
    expect(uninstallRes.actions.some((a) => a.path === join(fakeHome, '.cursor', 'mcp.json') && a.action === 'preserve')).toBe(true);
    expect(JSON.parse(readFileSync(claudeJsonPath, 'utf8')).mcpServers.pharos).toBeTruthy();

    const restoredClaude = readFileSync(claudeMd, 'utf8');
    expect(restoredClaude).toContain('# Personal instructions');
    expect(restoredClaude).not.toContain('<!-- pharos:begin -->');
    expect(readFileSync(join(workspace, 'AGENTS.md'), 'utf8')).not.toContain('prj_tech_poc');
  });

  it('protects user-authored skill folders without .pharos-managed marker on both install and uninstall', () => {
    const fakeHome = makeTempDir();
    const customSkillDir = join(fakeHome, '.claude', 'skills', 'pharos-reporter');
    mkdirSync(customSkillDir, { recursive: true });
    writeFileSync(join(customSkillDir, 'SKILL.md'), '# My custom user skill\n');

    const res = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
    });
    expect(res.actions.find((a) => a.path === customSkillDir)?.action).toBe('preserve');
    expect(readFileSync(join(customSkillDir, 'SKILL.md'), 'utf8')).toBe('# My custom user skill\n');

    const unRes = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      uninstall: true,
    });
    expect(unRes.actions.find((a) => a.path === customSkillDir)?.action).toBe('preserve');
    expect(existsSync(join(customSkillDir, 'SKILL.md'))).toBe(true);
  });

  it('aborts cleanly before any mutation on malformed JSON (without leaking tokens) or unbalanced markers', () => {
    const fakeHome = makeTempDir();
    mkdirSync(join(fakeHome, '.gemini'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    writeFileSync(
      join(fakeHome, '.claude.json'),
      '{ "mcpServers": { "pharos": { "Authorization": "Bearer leak-me-never" } } INVALID',
    );

    let caughtErr = '';
    try {
      runSetupCommand({ userHome: fakeHome, skillSourceDir: skillDir });
    } catch (err) {
      caughtErr = err instanceof Error ? err.message : String(err);
    }
    expect(caughtErr).toContain('Invalid JSON');
    expect(caughtErr).not.toContain('leak-me-never');
    // Earlier client (.gemini) must NOT have been mutated before failure
    expect(existsSync(join(fakeHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    // Fix JSON, test unbalanced managed marker guard
    writeFileSync(join(fakeHome, '.claude.json'), '{}');
    writeFileSync(join(fakeHome, '.claude', 'CLAUDE.md'), '# User notes\n<!-- pharos:begin -->\npartial');
    expect(() =>
      runSetupCommand({ userHome: fakeHome, agents: ['claude'], skillSourceDir: skillDir }),
    ).toThrow(/Unbalanced Pharos managed markers/);
  });

  it('enforces 0600 permissions on MCP configs, rejects symlinked configs/backups (M6), enforces origin-bound & HTTPS credentials (H6), and detects all Codex TOML pharos declarations', () => {
    const fakeHome = makeTempDir();
    const dotfilesDir = makeTempDir('pharos-dotfiles-');
    mkdirSync(join(fakeHome, '.cursor'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });

    // 1. Existing 0600 Cursor mcp.json with another server's secret must stay 0600 even when Pharos has no token
    const cursorMcp = join(fakeHome, '.cursor', 'mcp.json');
    writeFileSync(
      cursorMcp,
      JSON.stringify({ mcpServers: { privateApi: { headers: { Authorization: 'Bearer other-secret' } } } }),
      { mode: 0o600 },
    );
    if (process.platform !== 'win32') chmodSync(cursorMcp, 0o600);

    // 2. Symlinked ~/.claude/CLAUDE.md MUST be rejected and its target left untouched (M6)
    const realClaudeMd = join(dotfilesDir, 'CLAUDE.md');
    writeFileSync(realClaudeMd, '# Dotfiles Claude rules\n');
    const symlinkClaudeMd = join(fakeHome, '.claude', 'CLAUDE.md');
    symlinkSync(realClaudeMd, symlinkClaudeMd);

    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['claude'],
        url: 'http://127.0.0.1:4310/mcp',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/symlink/i);
    expect(readFileSync(realClaudeMd, 'utf8')).toBe('# Dotfiles Claude rules\n');
    rmSync(symlinkClaudeMd, { force: true });

    // Pre-planted symlink at .pre-pharos.bak MUST also be rejected (M6)
    const decoyTarget = join(dotfilesDir, 'decoy.txt');
    writeFileSync(decoyTarget, 'untouched\n');
    const bakSymlink = `${cursorMcp}.pre-pharos.bak`;
    symlinkSync(decoyTarget, bakSymlink);
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['cursor'],
        url: 'http://127.0.0.1:4310/mcp',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/symlink/i);
    expect(readFileSync(decoyTarget, 'utf8')).toBe('untouched\n');
    rmSync(bakSymlink, { force: true });

    // Normal Cursor + Claude setup succeeds with 0600 permissions on MCP configs and backups
    runSetupCommand({
      userHome: fakeHome,
      agents: ['cursor', 'claude'],
      url: 'http://127.0.0.1:4310/mcp',
      skillSourceDir: skillDir,
    });

    if (process.platform !== 'win32') {
      expect(statSync(cursorMcp).mode & 0o777).toBe(0o600);
      expect(statSync(bakSymlink).mode & 0o777).toBe(0o600);
      expect(statSync(join(fakeHome, '.claude.json')).mode & 0o777).toBe(0o600);
    }

    // 3. Reject --token / --token-env with non-loopback http:// URL (H6), while allowing loopback http:// and remote https://
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['claude'],
        url: 'http://pharos.example.com/mcp',
        token: 'secret-remote-tok',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/https:\/\//i);
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['claude'],
        url: 'http://192.168.1.50:4310/mcp',
        tokenEnv: 'MY_TOK',
        env: { MY_TOK: 'secret-lan-tok' },
        skillSourceDir: skillDir,
      }),
    ).toThrow(/https:\/\//i);
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['claude'],
        url: 'http://127.0.0.1:4310/mcp',
        token: 'local-loopback-tok',
        skillSourceDir: skillDir,
      }),
    ).not.toThrow();

    // 4. Codex TOML cross-origin change clears Authorization and bearer_token_env_var (H6)
    const codexTomlPath = join(fakeHome, '.codex', 'config.toml');
    writeFileSync(
      codexTomlPath,
      [
        '# pharos:mcp:begin',
        '[mcp_servers.pharos]',
        'url = "https://alpha.example.com/mcp"',
        'bearer_token_env_var = "OLD_PHAROS_TOKEN"',
        '',
        '[mcp_servers.pharos.http_headers]',
        'Authorization = "Bearer alpha-secret"',
        '# pharos:mcp:end',
        '',
      ].join('\n'),
    );
    // Same-origin path update keeps credentials
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      url: 'https://alpha.example.com/v2/mcp',
      skillSourceDir: skillDir,
    });
    const codexSameOrigin = readFileSync(codexTomlPath, 'utf8');
    expect(codexSameOrigin).toContain('url = "https://alpha.example.com/v2/mcp"');
    expect(codexSameOrigin).toContain('Authorization = "Bearer alpha-secret"');
    expect(codexSameOrigin).toContain('bearer_token_env_var = "OLD_PHAROS_TOKEN"');

    // Different origin clears credentials cleanly
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      url: 'https://beta.example.com/mcp',
      skillSourceDir: skillDir,
    });
    const codexCrossOrigin = readFileSync(codexTomlPath, 'utf8');
    expect(codexCrossOrigin).toContain('url = "https://beta.example.com/mcp"');
    expect(codexCrossOrigin).not.toContain('alpha-secret');
    expect(codexCrossOrigin).not.toContain('OLD_PHAROS_TOKEN');
    expect(codexCrossOrigin).not.toContain('http_headers');

    // Explicit --token on cross-origin change configures ONLY the new token
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      url: 'https://gamma.example.com/mcp',
      token: 'gamma-secret',
      skillSourceDir: skillDir,
    });
    const codexNewToken = readFileSync(codexTomlPath, 'utf8');
    expect(codexNewToken).toContain('url = "https://gamma.example.com/mcp"');
    expect(codexNewToken).toContain('Authorization = "Bearer gamma-secret"');
    expect(codexNewToken).not.toContain('alpha-secret');

    // 5. All 3 alternative valid Codex TOML pharos declarations must be detected & preserved without duplicate headers
    const altTomls = [
      '[mcp_servers."pharos"]\nurl = "https://existing.example.com/mcp"\n',
      '[mcp_servers]\npharos = { url = "https://existing.example.com/mcp" }\n',
      'mcp_servers.pharos.url = "https://existing.example.com/mcp"\n',
    ];
    for (const content of altTomls) {
      expect(hasUnmanagedCodexPharosEntry(content)).toBe(true);
      writeFileSync(codexTomlPath, content);
      const res = runSetupCommand({
        userHome: fakeHome,
        agents: ['codex'],
        url: 'http://127.0.0.1:4310/mcp',
        skillSourceDir: skillDir,
      });
      expect(res.actions.find((a) => a.path === codexTomlPath)?.action).toBe('preserve');
      expect(readFileSync(codexTomlPath, 'utf8')).toBe(content);
    }
  });

  it('prints clear client guidance when no agent directories exist and never suggests npx pharos', () => {
    const emptyHome = makeTempDir('pharos-empty-home-');
    const out: string[] = [];
    const res = runSetupCommand({
      userHome: emptyHome,
      skillSourceDir: skillDir,
      writeOut: (l) => out.push(l),
    });
    expect(res.detectedClients).toEqual([]);
    expect(res.targetClients).toEqual([]);
    const text = out.join('\n');
    expect(text).toContain('~/.gemini');
    expect(text).toContain('~/.claude');
    expect(text).toContain('~/.codex');
    expect(text).toContain('~/.cursor');
    expect(text).toContain('antigravity|claude|codex|cursor|all');
    expect(text).not.toContain('npx pharos');
  });

  it('H6 & M6 Round 2: rejects inherited remote plaintext HTTP credentials on URL-only update and rejects symlinked managed skill dirs', () => {
    const fakeHome = makeTempDir('pharos-setup-r2-');
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });

    // Pre-existing remote plaintext HTTP config with Bearer token (JSON + Codex TOML)
    writeFileSync(
      join(fakeHome, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          pharos: {
            type: 'http',
            url: 'http://remote.example.com/mcp',
            headers: { Authorization: 'Bearer leaked-token' },
          },
        },
      }),
    );
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['claude'],
        url: 'http://remote.example.com/mcp?v=2',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/https:\/\//i);

    writeFileSync(
      join(fakeHome, '.codex', 'config.toml'),
      [
        '# pharos:mcp:begin',
        '[mcp_servers.pharos]',
        'url = "http://remote.example.com/mcp"',
        '',
        '[mcp_servers.pharos.http_headers]',
        'Authorization = "Bearer leaked-token"',
        '# pharos:mcp:end',
        '',
      ].join('\n'),
    );
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['codex'],
        url: 'http://remote.example.com/mcp?v=2',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/https:\/\//i);

    // Symlinked managed skill directory must be refused instead of followed/deleted
    const decoyDir = makeTempDir('pharos-skill-decoy-');
    mkdirSync(join(fakeHome, '.claude', 'skills'), { recursive: true });
    symlinkSync(decoyDir, join(fakeHome, '.claude', 'skills', 'pharos-reporter'));
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: ['claude'],
        url: 'http://127.0.0.1:4310/mcp',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/symlink/i);

    // Symlinked ancestor directory (~/.agents/skills -> decoyDir) must also be refused
    const fakeHome2 = makeTempDir('pharos-setup-ancestor-symlink-');
    mkdirSync(join(fakeHome2, '.agents'), { recursive: true });
    symlinkSync(decoyDir, join(fakeHome2, '.agents', 'skills'));
    expect(() =>
      runSetupCommand({
        userHome: fakeHome2,
        agents: ['codex'],
        url: 'http://127.0.0.1:4310/mcp',
        skillSourceDir: skillDir,
      }),
    ).toThrow(/symlink/i);
  });

  it('inspectLocalAgentSetup reports detected clients, MCP configuration, and per-client hook health read-only without following symlinks', () => {
    const fakeHome = makeTempDir('pharos-inspect-local-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });

    // Initially detected, none configured, hooks disabled
    const initial = inspectLocalAgentSetup(fakeHome);
    expect(initial.detected).toEqual(['antigravity', 'claude', 'codex']);
    expect(initial.configured).toEqual([]);
    expect(initial.hooks.antigravity?.status).toBe('disabled');
    expect(initial.hooks.claude?.status).toBe('disabled');
    expect(initial.hooks.codex?.status).toBe('disabled');

    // After setup runs for antigravity + codex, both Antigravity and Codex 4-layer hooks are installed
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'codex'],
      url: 'http://127.0.0.1:4310/mcp',
      skillSourceDir: skillDir,
      writeOut: () => undefined,
    });
    const afterInstall = inspectLocalAgentSetup(fakeHome);
    expect(afterInstall.detected).toEqual(['antigravity', 'claude', 'codex']);
    expect(afterInstall.configured).toEqual(['antigravity', 'codex']);
    expect(afterInstall.hooks.antigravity?.status).toBe('installed');
    expect(afterInstall.hooks.codex?.status).toBe('installed');
    expect(afterInstall.hooks.claude?.status).toBe('disabled');

    // Missing script behind a live registration reports missing_script
    rmSync(join(fakeHome, '.gemini', 'config', 'plugins', 'pharos', 'hooks', 'session-orient.mjs'));
    expect(inspectLocalAgentSetup(fakeHome).hooks.antigravity?.status).toBe('missing_script');

    // Intentional --no-hook reports disabled (not broken)
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'claude'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(inspectLocalAgentSetup(fakeHome).hooks.antigravity?.status).toBe('disabled');
    expect(inspectLocalAgentSetup(fakeHome).hooks.claude?.status).toBe('disabled');

    // Managed Claude script without settings.json registration reports unregistered
    mkdirSync(join(fakeHome, '.claude', 'hooks'), { recursive: true });
    const claudeScript = join(fakeHome, '.claude', 'hooks', 'pharos-session-orient.mjs');
    writeFileSync(claudeScript, '#!/usr/bin/env node\n// pharos-managed-hook\n');
    expect(inspectLocalAgentSetup(fakeHome).hooks.claude?.status).toBe('unregistered');

    // Unmanaged Claude script reports custom
    writeFileSync(claudeScript, '#!/usr/bin/env node\nconsole.log("custom");\n');
    expect(inspectLocalAgentSetup(fakeHome).hooks.claude?.status).toBe('custom');

    // Corrupt Claude settings.json reports invalid_config without throwing
    writeFileSync(join(fakeHome, '.claude', 'settings.json'), '{not-json');
    expect(inspectLocalAgentSetup(fakeHome).hooks.claude?.status).toBe('invalid_config');
  });

  it('formatShellNodeCommand and validateWorkspaceProjectId enforce portable quoting and strict IDs', () => {
    // POSIX single-quoting prevents expansion of spaces, quotes, $VARS, backticks, and Unicode
    expect(
      formatShellNodeCommand("/Users/Alice O'Connor/$HOME `id`/café/pharos-session-orient.mjs", 'darwin'),
    ).toBe("node '/Users/Alice O'\\''Connor/$HOME `id`/café/pharos-session-orient.mjs'");
    expect(
      formatShellNodeCommand('/home/user with spaces/(test)/pharos-session-orient.mjs', 'linux'),
    ).toBe("node '/home/user with spaces/(test)/pharos-session-orient.mjs'");
    // Windows double-quoting preserves spaces, backslashes, and Unicode
    expect(
      formatShellNodeCommand('C:\\Users\\Alice Smith\\café\\.claude\\hooks\\pharos-session-orient.mjs', 'win32'),
    ).toBe('node "C:\\Users\\Alice Smith\\café\\.claude\\hooks\\pharos-session-orient.mjs"');
    expect(() => formatShellNodeCommand('/tmp/bad\npath.mjs', 'linux')).toThrow(/control characters/i);
    expect(() => formatShellNodeCommand('C:\\bad"path.mjs', 'win32')).toThrow(/quote/i);

    // Project ID validation shared between install and SessionStart detection
    expect(validateWorkspaceProjectId('  prj_proactive-01  ')).toBe('prj_proactive-01');
    expect(() => validateWorkspaceProjectId('prj_demo!bad')).toThrow(/Invalid Pharos project ID/);
    expect(() => validateWorkspaceProjectId('prj demo')).toThrow(/Invalid Pharos project ID/);
    expect(() => validateWorkspaceProjectId('-leading-dash')).toThrow(/Invalid Pharos project ID/);
    expect(() => validateWorkspaceProjectId('prj_demo\nInjected')).toThrow(/Invalid Pharos project ID/);
  });

  it('installs Antigravity SessionStart hook with exact handler & injectSteps contract and parses only managed project blocks', () => {
    const fakeHome = makeTempDir('pharos-agy-orient-');
    const anchoredWs = makeTempDir('pharos-agy-anchored-');
    const plainWs = makeTempDir('pharos-agy-plain-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });

    // Pre-populate AGENTS.md with an example BEFORE the managed block to verify example text is ignored
    writeFileSync(
      join(anchoredWs, 'AGENTS.md'),
      [
        '# Workspace Notes',
        '',
        'Example mapping docs: `- **Pharos Project ID:** \`prj_fake_doc_example\``',
        '',
      ].join('\n'),
    );

    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
      projectId: 'prj_real_workspace',
      projectDir: anchoredWs,
    });

    const agyPluginDir = join(fakeHome, '.gemini', 'config', 'plugins', 'pharos');
    const agyHooksJson = JSON.parse(readFileSync(join(agyPluginDir, 'hooks.json'), 'utf8'));
    expect(agyHooksJson).toEqual({
      'pharos-session-orient': {
        SessionStart: [
          {
            type: 'command',
            command: 'node ./hooks/session-orient.mjs',
            timeout: 5,
          },
        ],
      },
      'pharos-turn-cue': {
        PreInvocation: [
          {
            type: 'command',
            command: 'node ./hooks/turn-cue.mjs',
            timeout: 5,
          },
        ],
      },
      'pharos-pretool-guard': {
        PreToolUse: [
          {
            matcher: 'write_file|run_command',
            hooks: [
              {
                type: 'command',
                command: 'node ./hooks/pretool-guard.mjs',
                timeout: 5,
              },
            ],
          },
        ],
      },
      'pharos-report-nudge': {
        PostToolUse: [
          {
            matcher: 'write_file',
            hooks: [
              {
                type: 'command',
                command: 'node ./hooks/report-nudge.mjs',
                timeout: 5,
              },
            ],
          },
        ],
      },
      'pharos-delivery-guard': {
        Stop: [
          {
            type: 'command',
            command: 'node ./hooks/delivery-guard.mjs',
            timeout: 5,
          },
        ],
      },
    });

    const agyOrientScript = join(agyPluginDir, 'hooks', 'session-orient.mjs');

    // Anchored workspace resolves the managed block ID (NOT the earlier doc example)
    const anchoredOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: anchoredWs }),
        encoding: 'utf8',
      }),
    );
    expect(Object.keys(anchoredOut)).toEqual(['injectSteps']);
    expect(anchoredOut.injectSteps).toHaveLength(1);
    const anchoredMsg = anchoredOut.injectSteps[0].systemMessage.systemMessage;
    expect(anchoredMsg).toContain('"prj_real_workspace"');
    expect(anchoredMsg).not.toContain('prj_fake_doc_example');
    expect(anchoredMsg).toContain('pharos:project_snapshot');

    // workspacePaths fallback works when cwd is absent
    const wsPathsOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ workspacePaths: [anchoredWs] }),
        encoding: 'utf8',
      }),
    );
    expect(wsPathsOut.injectSteps[0].systemMessage.systemMessage).toContain('"prj_real_workspace"');

    // Plain workspace falls back to list_projects discovery
    const plainOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: plainWs }),
        encoding: 'utf8',
      }),
    );
    expect(plainOut.injectSteps[0].systemMessage.systemMessage).toContain('pharos:list_projects');

    // Partial/corrupt ID inside managed block falls back cleanly to discovery (never partial match)
    const badIdWs = makeTempDir('pharos-bad-id-ws-');
    writeFileSync(
      join(badIdWs, 'AGENTS.md'),
      '<!-- pharos:project:begin -->\n- **Pharos Project ID:** `prj_demo!bad`\n<!-- pharos:project:end -->\n',
    );
    const badIdOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: badIdWs }),
        encoding: 'utf8',
      }),
    );
    expect(badIdOut.injectSteps[0].systemMessage.systemMessage).not.toContain('prj_demo');
    expect(badIdOut.injectSteps[0].systemMessage.systemMessage).toContain('pharos:list_projects');

    // Symlinked AGENTS.md is never followed
    const symlinkWs = makeTempDir('pharos-agy-symlink-ws-');
    symlinkSync(join(anchoredWs, 'AGENTS.md'), join(symlinkWs, 'AGENTS.md'));
    const symlinkOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: symlinkWs }),
        encoding: 'utf8',
      }),
    );
    expect(symlinkOut.injectSteps[0].systemMessage.systemMessage).not.toContain('prj_real_workspace');
    expect(symlinkOut.injectSteps[0].systemMessage.systemMessage).toContain('pharos:list_projects');

    // Orphan closing marker preceding a valid block falls back to discovery
    const orphanEndWs = makeTempDir('pharos-orphan-end-ws-');
    writeFileSync(
      join(orphanEndWs, 'AGENTS.md'),
      '<!-- pharos:project:end -->\n<!-- pharos:project:begin -->\n- **Pharos Project ID:** `prj_orphan`\n<!-- pharos:project:end -->\n',
    );
    const orphanOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: orphanEndWs }),
        encoding: 'utf8',
      }),
    );
    expect(orphanOut.injectSteps[0].systemMessage.systemMessage).not.toContain('prj_orphan');
    expect(orphanOut.injectSteps[0].systemMessage.systemMessage).toContain('pharos:list_projects');

    // Oversized AGENTS.md (>32 KiB) with a second block beyond 32 KiB fails closed to discovery
    const hugeWs = makeTempDir('pharos-huge-agents-ws-');
    writeFileSync(
      join(hugeWs, 'AGENTS.md'),
      [
        '<!-- pharos:project:begin -->',
        '- **Pharos Project ID:** `prj_first_block`',
        '<!-- pharos:project:end -->',
        'x'.repeat(35000),
        '<!-- pharos:project:begin -->',
        '- **Pharos Project ID:** `prj_second_block`',
        '<!-- pharos:project:end -->',
      ].join('\n'),
    );
    const hugeOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: hugeWs }),
        encoding: 'utf8',
      }),
    );
    expect(hugeOut.injectSteps[0].systemMessage.systemMessage).not.toContain('prj_first_block');
    expect(hugeOut.injectSteps[0].systemMessage.systemMessage).toContain('pharos:list_projects');

    // Duplicate balanced blocks are rejected by both setup and uninstall
    const dupWs = makeTempDir('pharos-dup-block-ws-');
    writeFileSync(
      join(dupWs, 'AGENTS.md'),
      [
        '<!-- pharos:project:begin -->',
        '- **Pharos Project ID:** `prj_one`',
        '<!-- pharos:project:end -->',
        '<!-- pharos:project:begin -->',
        '- **Pharos Project ID:** `prj_two`',
        '<!-- pharos:project:end -->',
      ].join('\n'),
    );
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: [],
        skillSourceDir: skillDir,
        projectId: 'prj_one',
        projectDir: dupWs,
      }),
    ).toThrow(/Duplicate Pharos managed markers/);
    expect(() =>
      runSetupCommand({
        userHome: fakeHome,
        agents: [],
        projectId: 'prj_one',
        projectDir: dupWs,
        uninstall: true,
      }),
    ).toThrow(/Duplicate Pharos managed markers/);
  });

  it('preserves user-owned Antigravity plugins, shared handlers under Pharos keys, custom hooks.json entries, and unrelated scripts across install, --no-hook, and --uninstall', () => {
    // 1. Unmanaged existing Antigravity plugin (no .pharos-managed marker) is completely untouched
    const customHome = makeTempDir('pharos-agy-unmanaged-');
    const customPluginDir = join(customHome, '.gemini', 'config', 'plugins', 'pharos');
    mkdirSync(join(customPluginDir, 'hooks'), { recursive: true });
    writeFileSync(join(customPluginDir, 'plugin.json'), '{"name":"custom-user-plugin"}\n');
    writeFileSync(join(customPluginDir, 'hooks.json'), '{"user-hook":{"SessionStart":[]}}\n');
    writeFileSync(join(customPluginDir, 'hooks', 'user.mjs'), '// user hook\n');

    const res = runSetupCommand({
      userHome: customHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(res.actions.find((a) => a.path === customPluginDir)?.action).toBe('preserve');
    expect(existsSync(join(customPluginDir, '.pharos-managed'))).toBe(false);
    expect(readFileSync(join(customPluginDir, 'plugin.json'), 'utf8')).toBe('{"name":"custom-user-plugin"}\n');
    expect(readFileSync(join(customPluginDir, 'hooks.json'), 'utf8')).toBe('{"user-hook":{"SessionStart":[]}}\n');
    expect(existsSync(join(customPluginDir, 'hooks', 'user.mjs'))).toBe(true);

    // --uninstall also preserves unmanaged plugin
    runSetupCommand({
      userHome: customHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(existsSync(join(customPluginDir, 'hooks', 'user.mjs'))).toBe(true);

    // 2. Managed plugin with:
    //    - custom handler INSIDE pharos-session-orient.SessionStart
    //    - custom sibling handler INSIDE pharos-report-nudge.PostToolUse
    //    - extra user hook key in hooks.json & extra script in hooks/
    const managedHome = makeTempDir('pharos-agy-managed-custom-');
    mkdirSync(join(managedHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: managedHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const managedPluginDir = join(managedHome, '.gemini', 'config', 'plugins', 'pharos');
    const hooksJsonPath = join(managedPluginDir, 'hooks.json');
    const customSessionHandler = { type: 'command', command: 'node ./hooks/custom-orient.mjs' };
    const customNudgeHandler = { type: 'command', command: 'node ./hooks/custom-nudge.mjs' };
    const customTopLevelHook = { SessionStart: [{ type: 'command', command: 'node ./hooks/custom.mjs' }] };
    const hooksDoc = JSON.parse(readFileSync(hooksJsonPath, 'utf8'));
    hooksDoc['pharos-session-orient'].SessionStart.unshift(customSessionHandler);
    hooksDoc['pharos-report-nudge'].PostToolUse[0].hooks.unshift(customNudgeHandler);
    hooksDoc['my-custom-hook'] = customTopLevelHook;
    writeFileSync(hooksJsonPath, `${JSON.stringify(hooksDoc, null, 2)}\n`);
    writeFileSync(join(managedPluginDir, 'hooks', 'custom.mjs'), '// keep me\n');

    // Re-running setup merges managed handlers WITHOUT overwriting custom handlers under Pharos keys
    runSetupCommand({
      userHome: managedHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const afterReinstall = JSON.parse(readFileSync(hooksJsonPath, 'utf8'));
    expect(afterReinstall['pharos-session-orient'].SessionStart).toContainEqual(customSessionHandler);
    expect(afterReinstall['pharos-session-orient'].SessionStart).toContainEqual({
      type: 'command',
      command: 'node ./hooks/session-orient.mjs',
      timeout: 5,
    });
    expect(afterReinstall['pharos-report-nudge'].PostToolUse).toContainEqual({
      matcher: 'write_file',
      hooks: [customNudgeHandler],
    });
    expect(afterReinstall['my-custom-hook']).toEqual(customTopLevelHook);
    expect(existsSync(join(managedPluginDir, 'hooks', 'custom.mjs'))).toBe(true);

    // --no-hook strips ONLY Pharos handlers and managed scripts, preserving sibling handlers, custom key, and custom.mjs
    runSetupCommand({
      userHome: managedHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    const afterNoHook = JSON.parse(readFileSync(hooksJsonPath, 'utf8'));
    expect(afterNoHook).toEqual({
      'pharos-session-orient': { SessionStart: [customSessionHandler] },
      'pharos-report-nudge': { PostToolUse: [{ matcher: 'write_file', hooks: [customNudgeHandler] }] },
      'my-custom-hook': customTopLevelHook,
    });
    expect(existsSync(join(managedPluginDir, 'hooks', 'session-orient.mjs'))).toBe(false);
    expect(existsSync(join(managedPluginDir, 'hooks', 'report-nudge.mjs'))).toBe(false);
    expect(existsSync(join(managedPluginDir, 'hooks', 'delivery-guard.mjs'))).toBe(false);
    expect(existsSync(join(managedPluginDir, 'hooks', 'custom.mjs'))).toBe(true);
    expect(existsSync(`${hooksJsonPath}.pre-pharos.bak`)).toBe(true);

    // Real --uninstall removes Pharos-managed files WITHOUT deleting user-added custom.mjs, custom hooks.json entries, or backups
    const customUninstallRes = runSetupCommand({
      userHome: managedHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(customUninstallRes.actions.find((a) => a.path === managedPluginDir)?.action).toBe('preserve');
    expect(existsSync(join(managedPluginDir, 'plugin.json'))).toBe(false);
    expect(existsSync(join(managedPluginDir, 'rules', 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(managedPluginDir, 'skills', 'pharos-reporter'))).toBe(false);
    expect(existsSync(join(managedPluginDir, '.pharos-managed'))).toBe(false);
    expect(existsSync(join(managedPluginDir, 'hooks', 'custom.mjs'))).toBe(true);
    expect(existsSync(`${hooksJsonPath}.pre-pharos.bak`)).toBe(true);
    expect(JSON.parse(readFileSync(hooksJsonPath, 'utf8'))).toEqual(afterNoHook);

    // 3. Clean managed plugin (no user-added files) uninstalls cleanly removing the whole folder
    const cleanHome = makeTempDir('pharos-agy-clean-uninstall-');
    mkdirSync(join(cleanHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: cleanHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const cleanPluginDir = join(cleanHome, '.gemini', 'config', 'plugins', 'pharos');
    expect(existsSync(cleanPluginDir)).toBe(true);
    runSetupCommand({
      userHome: cleanHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(existsSync(cleanPluginDir)).toBe(false);
  });

  it('manages Claude Code SessionStart hook safely across shared groups, duplicates, unmanaged scripts, successful output, rollback, dry-run, --no-hook, and --uninstall', () => {
    const fakeHome = makeTempDir('pharos-claude-lifecycle-');
    const anchoredWs = makeTempDir('pharos-claude-anchored-');
    const plainWs = makeTempDir('pharos-claude-plain-');
    const claudeDir = join(fakeHome, '.claude');
    const hooksDir = join(claudeDir, 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    const hookScriptPath = join(hooksDir, 'pharos-session-orient.mjs');
    const settingsPath = join(claudeDir, 'settings.json');
    const canonicalCommand = formatShellNodeCommand(hookScriptPath);

    // 1. Unmanaged user script at the exact target path: preserved AND its SessionStart entry untouched on install, --no-hook, AND --uninstall
    //    (while the other 3 managed Pharos hooks install and uninstall cleanly around it)
    writeFileSync(hookScriptPath, '#!/usr/bin/env node\nconsole.log("user-owned");\n');
    const untouchedSettings = {
      permissions: { allow: ['Bash(git status)'] },
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [{ type: 'command', command: canonicalCommand }],
          },
        ],
      },
    };
    writeFileSync(settingsPath, `${JSON.stringify(untouchedSettings, null, 2)}\n`);
    const unmanagedInstall = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
    });
    expect(unmanagedInstall.actions.find((a) => a.path === hookScriptPath)?.action).toBe('preserve');
    const afterUnmanagedInstall = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(afterUnmanagedInstall.hooks.SessionStart).toEqual(untouchedSettings.hooks.SessionStart);
    expect(afterUnmanagedInstall.hooks.UserPromptSubmit).toHaveLength(1);
    expect(afterUnmanagedInstall.hooks.PreToolUse).toHaveLength(1);
    expect(afterUnmanagedInstall.hooks.Stop).toHaveLength(1);

    const unmanagedNoHook = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(unmanagedNoHook.actions.find((a) => a.path === hookScriptPath)?.action).toBe('preserve');
    expect(existsSync(hookScriptPath)).toBe(true);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual(untouchedSettings);

    const unmanagedUninstall = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      uninstall: true,
    });
    expect(unmanagedUninstall.actions.find((a) => a.path === hookScriptPath)?.action).toBe('preserve');
    expect(existsSync(hookScriptPath)).toBe(true);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual(untouchedSettings);

    // Remove unmanaged script & prior backup so we can exercise full managed lifecycle
    rmSync(hookScriptPath);
    for (const f of readdirSync(claudeDir)) {
      if (f.includes('.pre-pharos')) rmSync(join(claudeDir, f));
    }

    // 2. Pre-existing settings with:
    //    - an unrelated user hook that ALSO mentions "pharos-session-orient.mjs" in a wrapper command
    //    - a shared group containing BOTH a user hook and a duplicate Pharos hook
    //    - a canonical Pharos group (testing deduplication when group count stays identical)
    const wrapperHook = {
      type: 'command',
      command: 'my-wrapper /custom/dir/pharos-session-orient.mjs',
    };
    const siblingUserHook = {
      type: 'command',
      command: 'echo sibling-user-hook',
    };
    const canonicalPharosHook = {
      type: 'command',
      command: canonicalCommand,
      timeout: 5,
    };
    const initialSettings = {
      permissions: { allow: ['Bash(git status)'] },
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [wrapperHook],
          },
          {
            matcher: 'startup',
            hooks: [siblingUserHook, canonicalPharosHook],
          },
          {
            matcher: 'startup',
            hooks: [canonicalPharosHook],
          },
        ],
      },
    };
    writeFileSync(settingsPath, `${JSON.stringify(initialSettings, null, 2)}\n`);

    // Dry-run mutates nothing on disk
    const dryRes = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
      dryRun: true,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(existsSync(hookScriptPath)).toBe(false);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual(initialSettings);

    // Live install deduplicates shared-group Pharos hook while preserving wrapperHook and siblingUserHook
    runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
      projectId: 'prj_claude_demo',
      projectDir: anchoredWs,
    });
    expect(existsSync(hookScriptPath)).toBe(true);
    expect(existsSync(`${settingsPath}.pre-pharos.bak`)).toBe(true);
    const afterInstall = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(afterInstall).toEqual({
      permissions: { allow: ['Bash(git status)'] },
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [wrapperHook],
          },
          {
            matcher: 'startup',
            hooks: [siblingUserHook],
          },
          {
            matcher: 'startup|resume|clear|compact',
            hooks: [canonicalPharosHook],
          },
        ],
        UserPromptSubmit: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: formatShellNodeCommand(join(hooksDir, 'pharos-turn-cue.mjs')),
                timeout: 5,
              },
            ],
          },
        ],
        PreToolUse: [
          {
            matcher: 'Write|Bash',
            hooks: [
              {
                type: 'command',
                command: formatShellNodeCommand(join(hooksDir, 'pharos-pretool-guard.mjs')),
                timeout: 5,
              },
            ],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: formatShellNodeCommand(join(hooksDir, 'pharos-delivery-guard.mjs')),
                timeout: 5,
              },
            ],
          },
        ],
      },
    });

    // Execute managed Claude SessionStart hook against anchored and plain workspaces
    const anchoredOut = execFileSync(process.execPath, [hookScriptPath], {
      input: JSON.stringify({ cwd: anchoredWs }),
      encoding: 'utf8',
    });
    expect(anchoredOut).toContain('"prj_claude_demo"');
    expect(anchoredOut).toContain('pharos:project_snapshot');
    expect(anchoredOut).toContain('pharos:upsert_progress');

    const plainOut = execFileSync(process.execPath, [hookScriptPath], {
      input: JSON.stringify({ cwd: plainWs }),
      encoding: 'utf8',
    });
    expect(plainOut).toContain('pharos:list_projects');
    expect(plainOut).not.toContain('prj_claude_demo');

    // Repeat setup is idempotent
    const repeatRes = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
    });
    expect(repeatRes.actions.find((a) => a.path === settingsPath)?.action).toBe('preserve');
    expect(repeatRes.actions.find((a) => a.path === hookScriptPath)?.action).toBe('preserve');

    // Cleanup rollback preserves original settings.json content AND POSIX 0600 permissions if script deletion fails
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      chmodSync(settingsPath, 0o600);
      const beforeRollbackRaw = readFileSync(settingsPath, 'utf8');
      chmodSync(hooksDir, 0o500);
      try {
        expect(() =>
          syncClaudeSessionHook(fakeHome, { includeHook: false, dryRun: false }, []),
        ).toThrow();
      } finally {
        chmodSync(hooksDir, 0o700);
      }
      expect(readFileSync(settingsPath, 'utf8')).toBe(beforeRollbackRaw);
      expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
      expect(existsSync(hookScriptPath)).toBe(true);
    }

    // --no-hook removes ONLY the exact managed Pharos hook and script, preserving wrapperHook & siblingUserHook
    runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(existsSync(hookScriptPath)).toBe(false);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      permissions: { allow: ['Bash(git status)'] },
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [wrapperHook],
          },
          {
            matcher: 'startup',
            hooks: [siblingUserHook],
          },
        ],
      },
    });

    // Re-install and verify real --uninstall removes managed script, registration, rules, and skill while keeping user hooks & backup
    rmSync(`${settingsPath}.pre-pharos.bak`);
    runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
    });
    rmSync(`${settingsPath}.pre-pharos.bak`);
    runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      uninstall: true,
    });
    expect(existsSync(hookScriptPath)).toBe(false);
    expect(existsSync(`${settingsPath}.pre-pharos.bak`)).toBe(true);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      permissions: { allow: ['Bash(git status)'] },
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [wrapperHook],
          },
          {
            matcher: 'startup',
            hooks: [siblingUserHook],
          },
        ],
      },
    });
    expect(existsSync(join(claudeDir, 'skills', 'pharos-reporter'))).toBe(false);
  });

  it('SessionStart hooks emit neutral fallbacks on empty, malformed, non-object, and oversized UTF-8 byte stdin', () => {
    const fakeHome = makeTempDir('pharos-hook-stdin-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });

    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'claude'],
      skillSourceDir: skillDir,
    });

    const agyScript = join(fakeHome, '.gemini', 'config', 'plugins', 'pharos', 'hooks', 'session-orient.mjs');
    const claudeScript = join(fakeHome, '.claude', 'hooks', 'pharos-session-orient.mjs');

    // Multi-byte UTF-8 payload whose JS char length (< 30k) is under 65536 but byte length (> 80 KB) exceeds 65536
    const multiByteOversized = JSON.stringify({ cwd: '한'.repeat(28000) });
    expect(multiByteOversized.length).toBeLessThan(65536);
    expect(Buffer.byteLength(multiByteOversized, 'utf8')).toBeGreaterThan(65536);

    const invalidInputs = ['', '   \n', '{bad json', 'null', '123', '"hello"', '[]', multiByteOversized];
    for (const input of invalidInputs) {
      const agyOut = execFileSync(process.execPath, [agyScript], { input, encoding: 'utf8' });
      expect(JSON.parse(agyOut)).toEqual({});
      const claudeOut = execFileSync(process.execPath, [claudeScript], { input, encoding: 'utf8' });
      expect(claudeOut).toBe('');
    }
  });

  it('prevalidation and hook inspection reject malformed nested groups, non-regular script destinations, symlinked Cursor/Claude backups, and broken Antigravity hooks.json atomically', () => {
    // 1. Claude group missing hooks array or command object missing command aborts upfront & reports invalid_config
    const badGroupHome = makeTempDir('pharos-bad-group-');
    mkdirSync(join(badGroupHome, '.gemini'), { recursive: true });
    mkdirSync(join(badGroupHome, '.claude'), { recursive: true });
    const badSettingsPath = join(badGroupHome, '.claude', 'settings.json');
    writeFileSync(badSettingsPath, JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup' }] } }));
    expect(inspectLocalAgentSetup(badGroupHome).hooks.claude?.status).toBe('invalid_config');
    expect(() =>
      runSetupCommand({
        userHome: badGroupHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/hooks\.SessionStart\[0\]\.hooks/);
    expect(existsSync(join(badGroupHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    writeFileSync(
      badSettingsPath,
      JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command' }] }] } }),
    );
    expect(inspectLocalAgentSetup(badGroupHome).hooks.claude?.status).toBe('invalid_config');
    expect(() =>
      runSetupCommand({
        userHome: badGroupHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/hooks\.SessionStart\[0\]\.hooks\[0\]\.command/);

    // 2. Directory occupying Claude script path aborts upfront before mutating Antigravity
    const dirCollisionHome = makeTempDir('pharos-dir-collision-');
    mkdirSync(join(dirCollisionHome, '.gemini'), { recursive: true });
    mkdirSync(join(dirCollisionHome, '.claude', 'hooks', 'pharos-session-orient.mjs'), { recursive: true });
    expect(inspectLocalAgentSetup(dirCollisionHome).hooks.claude?.status).toBe('invalid_config');
    expect(() =>
      runSetupCommand({
        userHome: dirCollisionHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/non-regular file/i);
    expect(existsSync(join(dirCollisionHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    // 3. Directory occupying Antigravity script path aborts upfront (never silently treated as custom)
    const agyDirCollisionHome = makeTempDir('pharos-agy-dir-collision-');
    const agyPluginDir = join(agyDirCollisionHome, '.gemini', 'config', 'plugins', 'pharos');
    mkdirSync(join(agyPluginDir, 'hooks', 'session-orient.mjs'), { recursive: true });
    writeFileSync(join(agyPluginDir, '.pharos-managed'), 'managed\n');
    expect(inspectLocalAgentSetup(agyDirCollisionHome).hooks.antigravity?.status).toBe('invalid_config');
    expect(() =>
      runSetupCommand({
        userHome: agyDirCollisionHome,
        agents: ['antigravity'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/non-regular file/i);

    // 4. Malformed Antigravity pharos-session-orient.SessionStart aborts upfront & reports invalid_config
    const badAgyShapeHome = makeTempDir('pharos-bad-agy-shape-');
    const badAgyPlugin = join(badAgyShapeHome, '.gemini', 'config', 'plugins', 'pharos');
    mkdirSync(badAgyPlugin, { recursive: true });
    writeFileSync(join(badAgyPlugin, '.pharos-managed'), 'managed\n');
    writeFileSync(
      join(badAgyPlugin, 'hooks.json'),
      JSON.stringify({ 'pharos-session-orient': { SessionStart: [{ type: 'command' }] } }),
    );
    expect(inspectLocalAgentSetup(badAgyShapeHome).hooks.antigravity?.status).toBe('invalid_config');
    expect(() =>
      runSetupCommand({
        userHome: badAgyShapeHome,
        agents: ['antigravity'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/pharos-session-orient\.SessionStart\[0\]\.command/);

    // 5. Symlinked backup destinations (Claude settings & Cursor rule) fail even on --dry-run
    const badBakHome = makeTempDir('pharos-bad-bak-');
    const outsideTarget = makeTempDir('pharos-outside-bak-');
    const secretFile = join(outsideTarget, 'secret.txt');
    writeFileSync(secretFile, 'do-not-touch');
    mkdirSync(join(badBakHome, '.claude'), { recursive: true });
    writeFileSync(join(badBakHome, '.claude', 'settings.json'), '{"permissions":{}}');
    symlinkSync(secretFile, join(badBakHome, '.claude', 'settings.json.pre-pharos.bak'));
    expect(() =>
      runSetupCommand({
        userHome: badBakHome,
        agents: ['claude'],
        skillSourceDir: skillDir,
        dryRun: true,
      }),
    ).toThrow(/symlink/i);

    const badCursorBakHome = makeTempDir('pharos-bad-cursor-bak-');
    mkdirSync(join(badCursorBakHome, '.cursor', 'rules'), { recursive: true });
    symlinkSync(secretFile, join(badCursorBakHome, '.cursor', 'rules', 'pharos.mdc.pre-pharos.bak'));
    expect(() =>
      runSetupCommand({
        userHome: badCursorBakHome,
        agents: ['cursor'],
        skillSourceDir: skillDir,
        dryRun: true,
      }),
    ).toThrow(/symlink/i);

    // 6. Invalid --project ID aborts upfront before mutating any client
    const badProjectHome = makeTempDir('pharos-bad-project-');
    mkdirSync(join(badProjectHome, '.gemini'), { recursive: true });
    expect(() =>
      runSetupCommand({
        userHome: badProjectHome,
        agents: ['antigravity'],
        skillSourceDir: skillDir,
        projectId: 'prj_bad!id',
      }),
    ).toThrow(/Invalid Pharos project ID/);
    expect(existsSync(join(badProjectHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    // 7. Symlinked nested .pharos-managed inside a skill directory fails upfront on BOTH install and uninstall
    const badMarkerHome = makeTempDir('pharos-bad-skill-marker-');
    mkdirSync(join(badMarkerHome, '.gemini', 'config'), { recursive: true });
    const claudeSkillDir = join(badMarkerHome, '.claude', 'skills', 'pharos-reporter');
    mkdirSync(claudeSkillDir, { recursive: true });
    symlinkSync(secretFile, join(claudeSkillDir, '.pharos-managed'));
    expect(() =>
      runSetupCommand({
        userHome: badMarkerHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/symlink/i);
    expect(existsSync(join(badMarkerHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);
    expect(() =>
      runSetupCommand({
        userHome: badMarkerHome,
        agents: ['claude'],
        uninstall: true,
      }),
    ).toThrow(/symlink/i);
  });

  it('preserves user files in managed skill dirs, protects customized legacy hooks, preserves distinct backups, allows reinstall after backup-only uninstall, and restores exact POSIX modes on script rollback', () => {
    // 1. User-added files inside a managed skill dir survive reinstall AND --uninstall
    const skillHome = makeTempDir('pharos-skill-user-files-');
    mkdirSync(join(skillHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: skillHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const agyPluginDir = join(skillHome, '.gemini', 'config', 'plugins', 'pharos');
    const agySkillDir = join(agyPluginDir, 'skills', 'pharos-reporter');
    const customSkillNote = join(agySkillDir, 'my-notes.md');
    writeFileSync(customSkillNote, '# User custom note\n');
    runSetupCommand({
      userHome: skillHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(readFileSync(customSkillNote, 'utf8')).toBe('# User custom note\n');

    runSetupCommand({
      userHome: skillHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(readFileSync(customSkillNote, 'utf8')).toBe('# User custom note\n');
    expect(existsSync(join(agySkillDir, 'SKILL.md'))).toBe(false);
    expect(existsSync(join(agySkillDir, '.pharos-managed'))).toBe(false);

    // 2. Customized legacy report-nudge.mjs (retaining legacy header + pharos:publish_document) is preserved (NOT overwritten or deleted)
    const legacyHome = makeTempDir('pharos-legacy-custom-nudge-');
    mkdirSync(join(legacyHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: legacyHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const legacyNudgePath = join(
      legacyHome,
      '.gemini',
      'config',
      'plugins',
      'pharos',
      'hooks',
      'report-nudge.mjs',
    );
    const customLegacyBody =
      '#!/usr/bin/env node\n// Lightweight PostToolUse hook for Antigravity:\n// user edited pharos:publish_document\n';
    writeFileSync(legacyNudgePath, customLegacyBody);
    const legacyInstall = runSetupCommand({
      userHome: legacyHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(legacyInstall.actions.find((a) => a.path === legacyNudgePath)?.action).toBe('preserve');
    expect(readFileSync(legacyNudgePath, 'utf8')).toBe(customLegacyBody);
    runSetupCommand({
      userHome: legacyHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(readFileSync(legacyNudgePath, 'utf8')).toBe(customLegacyBody);

    // 3. Upgrade creating hooks.json.pre-pharos.bak -> uninstall (preserving backup) -> reinstall succeeds AND preserves backup
    //    Also deleting customized hooks.json when an older backup already exists saves a distinct backup of current contents!
    const upgradeHome = makeTempDir('pharos-agy-upgrade-reinstall-');
    const upgPluginDir = join(upgradeHome, '.gemini', 'config', 'plugins', 'pharos');
    const upgHooksJson = join(upgPluginDir, 'hooks.json');
    mkdirSync(join(upgPluginDir, 'hooks'), { recursive: true });
    writeFileSync(join(upgPluginDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    const oldStockV1 = '{"pharos-report-nudge":{"PostToolUse":[]}}\n';
    writeFileSync(upgHooksJson, oldStockV1);

    // Upgrade creates hooks.json.pre-pharos.bak with oldStockV1
    runSetupCommand({
      userHome: upgradeHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(readFileSync(`${upgHooksJson}.pre-pharos.bak`, 'utf8')).toBe(oldStockV1);

    // Customize hooks.json with a modified timeout on pharos-session-orient only, then uninstall
    const customizedEmptyAfterStrip = JSON.stringify(
      {
        'pharos-session-orient': {
          SessionStart: [{ type: 'command', command: 'node ./hooks/session-orient.mjs', timeout: 30 }],
        },
      },
      null,
      2,
    );
    writeFileSync(upgHooksJson, `${customizedEmptyAfterStrip}\n`);
    runSetupCommand({
      userHome: upgradeHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(existsSync(upgHooksJson)).toBe(false);
    // Original primary backup AND distinct removed backup holding current customized content BOTH exist!
    expect(readFileSync(`${upgHooksJson}.pre-pharos.bak`, 'utf8')).toBe(oldStockV1);
    const removedBaks = readdirSync(upgPluginDir).filter((f) =>
      /^hooks\.json\.pre-pharos-removed-[a-f0-9]+\.bak$/.test(f),
    );
    expect(removedBaks).toHaveLength(1);
    const [removedBak] = removedBaks;
    expect(removedBak).toBeDefined();
    if (!removedBak) throw new Error('Expected distinct removed backup file');
    expect(readFileSync(join(upgPluginDir, removedBak), 'utf8')).toBe(
      `${customizedEmptyAfterStrip}\n`,
    );
    // Hook health reports disabled (NOT custom) when only backups remain
    expect(inspectLocalAgentSetup(upgradeHome).hooks.antigravity?.status).toBe('disabled');

    // Subsequent reinstall succeeds despite leftover backup files and keeps backups intact!
    runSetupCommand({
      userHome: upgradeHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(existsSync(join(upgPluginDir, '.pharos-managed'))).toBe(true);
    expect(existsSync(join(upgPluginDir, 'plugin.json'))).toBe(true);
    expect(existsSync(upgHooksJson)).toBe(true);
    expect(readFileSync(`${upgHooksJson}.pre-pharos.bak`, 'utf8')).toBe(oldStockV1);
    expect(inspectLocalAgentSetup(upgradeHome).hooks.antigravity?.status).toBe('installed');

    // 3b. Rewriting hooks.json during --no-hook when an older backup already exists AND unrelated handlers survive
    //     preserves BOTH the original .pre-pharos.bak AND a distinct backup of the pre-rewrite customized hooks.json
    const customizedWithUserHook = `${JSON.stringify(
      {
        'pharos-session-orient': {
          SessionStart: [{ type: 'command', command: 'node ./hooks/session-orient.mjs', timeout: 45 }],
        },
        'my-extra': { SessionStart: [{ type: 'command', command: 'node ./hooks/extra.mjs' }] },
      },
      null,
      2,
    )}\n`;
    writeFileSync(upgHooksJson, customizedWithUserHook);
    runSetupCommand({
      userHome: upgradeHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(readFileSync(`${upgHooksJson}.pre-pharos.bak`, 'utf8')).toBe(oldStockV1);
    const allDistinctBaks = readdirSync(upgPluginDir).filter((f) =>
      /^hooks\.json\.pre-pharos-removed-[a-f0-9]+\.bak$/.test(f),
    );
    expect(
      allDistinctBaks.some((f) => readFileSync(join(upgPluginDir, f), 'utf8') === customizedWithUserHook),
    ).toBe(true);

    // 4. Skill upgrade preserves untracked user file colliding with a newly added bundle filename,
    //    nested backup-only skill reinstalls SKILL.md, symlinked skill file fails upfront on dry-run,
    //    and marker substring spoof ("// pharos-managed-hook-disabled") is treated as unmanaged!
    const collisionHome = makeTempDir('pharos-skill-collision-');
    const customBundle = makeTempDir('pharos-skill-bundle-v2-');
    writeFileSync(join(customBundle, 'SKILL.md'), '# Skill v1\n');
    mkdirSync(join(collisionHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: collisionHome,
      agents: ['antigravity'],
      skillSourceDir: customBundle,
    });
    const colSkillDir = join(
      collisionHome,
      '.gemini',
      'config',
      'plugins',
      'pharos',
      'skills',
      'pharos-reporter',
    );
    // User adds extra-guide.md AND a backup inside the skill dir; v2 bundle introduces extra-guide.md
    writeFileSync(join(colSkillDir, 'extra-guide.md'), '# User-authored guide\n');
    writeFileSync(join(colSkillDir, 'notes.pre-pharos.bak'), 'backup-only\n');
    writeFileSync(join(customBundle, 'extra-guide.md'), '# Bundled v2 guide\n');
    const colRes = runSetupCommand({
      userHome: collisionHome,
      agents: ['antigravity'],
      skillSourceDir: customBundle,
    });
    expect(colRes.actions.find((a) => a.path === join(colSkillDir, 'extra-guide.md'))?.action).toBe(
      'preserve',
    );
    expect(readFileSync(join(colSkillDir, 'extra-guide.md'), 'utf8')).toBe('# User-authored guide\n');
    // Uninstall preserves user's extra-guide.md and notes.pre-pharos.bak while removing SKILL.md
    runSetupCommand({
      userHome: collisionHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(readFileSync(join(colSkillDir, 'extra-guide.md'), 'utf8')).toBe('# User-authored guide\n');
    expect(existsSync(join(colSkillDir, 'SKILL.md'))).toBe(false);

    // Remove extra-guide.md so ONLY notes.pre-pharos.bak remains inside nested skill dir -> reinstall restores SKILL.md!
    rmSync(join(colSkillDir, 'extra-guide.md'));
    runSetupCommand({
      userHome: collisionHome,
      agents: ['antigravity'],
      skillSourceDir: customBundle,
    });
    expect(readFileSync(join(colSkillDir, 'SKILL.md'), 'utf8')).toBe('# Skill v1\n');
    expect(existsSync(join(colSkillDir, 'notes.pre-pharos.bak'))).toBe(true);

    // Symlink occupying a managed skill file fails upfront BEFORE mutating earlier clients even on --dry-run
    const symSkillHome = makeTempDir('pharos-symlink-skill-file-');
    const outsideTarget = makeTempDir('pharos-outside-skill-');
    const outsideFile = join(outsideTarget, 'outside.md');
    writeFileSync(outsideFile, 'secret');
    mkdirSync(join(symSkillHome, '.gemini', 'config'), { recursive: true });
    const claudeSymSkill = join(symSkillHome, '.claude', 'skills', 'pharos-reporter');
    mkdirSync(claudeSymSkill, { recursive: true });
    writeFileSync(
      join(claudeSymSkill, '.pharos-managed'),
      'Managed by `pharos setup`.\nmanaged-file: SKILL.md\n',
    );
    symlinkSync(outsideFile, join(claudeSymSkill, 'SKILL.md'));
    expect(() =>
      runSetupCommand({
        userHome: symSkillHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: customBundle,
        dryRun: true,
      }),
    ).toThrow(/symlink/i);
    expect(existsSync(join(symSkillHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    // Marker substring spoof ("// pharos-managed-hook-disabled") is treated as user-customized (NOT managed)
    const spoofHome = makeTempDir('pharos-marker-spoof-');
    mkdirSync(join(spoofHome, '.claude', 'hooks'), { recursive: true });
    const spoofScript = join(spoofHome, '.claude', 'hooks', 'pharos-session-orient.mjs');
    const spoofBody = '#!/usr/bin/env node\n// pharos-managed-hook-disabled\nconsole.log("custom");\n';
    writeFileSync(spoofScript, spoofBody);
    expect(inspectLocalAgentSetup(spoofHome).hooks.claude?.status).toBe('custom');
    const spoofInstall = runSetupCommand({
      userHome: spoofHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
    });
    expect(spoofInstall.actions.find((a) => a.path === spoofScript)?.action).toBe('preserve');
    expect(readFileSync(spoofScript, 'utf8')).toBe(spoofBody);
    runSetupCommand({
      userHome: spoofHome,
      agents: ['claude'],
      uninstall: true,
    });
    expect(readFileSync(spoofScript, 'utf8')).toBe(spoofBody);

    // 5. Script update rollback restores the EXACT captured POSIX mode (e.g. 0775, NOT intersected 0755)
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const modeHome = makeTempDir('pharos-exact-mode-rollback-');
      const claudeDir = join(modeHome, '.claude');
      const hooksDir = join(claudeDir, 'hooks');
      const scriptPath = join(hooksDir, 'pharos-session-orient.mjs');
      mkdirSync(claudeDir, { recursive: true });
      // First install so skill and CLAUDE.md are already up to date (no writes in ~/.claude before settings.json)
      runSetupCommand({
        userHome: modeHome,
        agents: ['claude'],
        skillSourceDir: skillDir,
      });
      // Replace managed script with older managed content at 0775 and clear settings.json registration so install must write both
      const oldManagedScript = '#!/usr/bin/env node\n// pharos-managed-hook\n// v0\n';
      writeFileSync(scriptPath, oldManagedScript);
      chmodSync(scriptPath, 0o775);
      expect(statSync(scriptPath).mode & 0o777).toBe(0o775);
      rmSync(join(claudeDir, 'settings.json'));

      // Make ~/.claude read-only (0500) while ~/.claude/hooks stays writable (0700):
      // hookScriptPath updates to 0755, then settings.json creation fails -> rollback must restore exact 0775!
      chmodSync(claudeDir, 0o500);
      try {
        expect(() =>
          syncClaudeSessionHook(modeHome, { includeHook: true, dryRun: false }, []),
        ).toThrow();
      } finally {
        chmodSync(claudeDir, 0o700);
      }
      expect(readFileSync(scriptPath, 'utf8')).toBe(oldManagedScript);
      expect(statSync(scriptPath).mode & 0o777).toBe(0o775);
    }
  });

  it('upgrades untouched main legacy skill installations cleanly, validates source bundles & distinct backup slots upfront, and checks Claude startup matcher applicability', () => {
    // 1. Untouched `main` installation (1-line .pharos-managed + exact main SKILL.md) upgrades, uninstalls, and reinstalls cleanly
    const mainHome = makeTempDir('pharos-main-upgrade-');
    const mainPluginDir = join(mainHome, '.gemini', 'config', 'plugins', 'pharos');
    const mainSkillDir = join(mainPluginDir, 'skills', 'pharos-reporter');
    mkdirSync(mainSkillDir, { recursive: true });
    const currentSkillMd = readFileSync(join(skillDir, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    // The skill before read_document joined the tool table.
    const priorPreTidySkillMd = currentSkillMd.replace(
      /\n   - \*\*Tidy without republishing:\*\*[^\n]*/,
      '',
    );
    expect(createHash('sha256').update(priorPreTidySkillMd, 'utf8').digest('hex')).toBe(
      '865e31bbffce98e000fa282b884d436846d3ca615827c8e671ed987a70df38ac',
    );
    const priorPreReadDocumentSkillMd = priorPreTidySkillMd
      .replace(/^\| `read_document` .*\n/m, '')
      .replaceAll('8-tool', '7-tool')
      .replaceAll('8-Tool', '7-Tool');
    expect(createHash('sha256').update(priorPreReadDocumentSkillMd, 'utf8').digest('hex')).toBe(
      'fbaac6e2a2c09b0a767a308c04e99a87a5f23b386d847a2589017b4665c394fb',
    );
    const priorPreDocumentHierarchySkillMd = priorPreReadDocumentSkillMd.replace(
      /\n   - \*\*Optional wiki fields\*\*[^\n]*/,
      '',
    );
    expect(priorPreDocumentHierarchySkillMd).not.toBe(priorPreReadDocumentSkillMd);
    expect(createHash('sha256').update(priorPreDocumentHierarchySkillMd, 'utf8').digest('hex')).toBe(
      'c084985372171f2185a24b85cbc6d94e21480f8a991b45cc6a814620c4f86a7d',
    );
    // Restore the inbox table row and workflow from before opt-in assignment filtering.
    const priorInboxSkillMd = priorPreDocumentHierarchySkillMd
      .replace(
        /^\| `list_inbox` .*$/m,
        '| `list_inbox`       | Cross-project owner requests, decisions, unclaimed ready tasks, and addressed notes/handoffs (`forAgent`: `"claude"` \\| `"gemini"` \\| `"codex"` \\| `"owner"`).                                                                                                           |',
      )
      .replace(/\n   - Omitting `readyScope`[^\n]*(?:\n   - [^\n]*){2}/, '');
    expect(createHash('sha256').update(priorInboxSkillMd, 'utf8').digest('hex')).toBe(
      'a5c91e7b8bb86d95cbf6774307321cd079bc0fad132128c6d79360a3375084c8',
    );
    // The skill before the Solo review-mode step (step 10 of the fulfillment workflow) was added
    const priorPreSoloReviewSkillMd = priorInboxSkillMd.replace(
      /\n10\. \*\*Solo Web-AI workspaces[^\n]*/,
      '',
    );
    expect(priorPreSoloReviewSkillMd).not.toBe(priorInboxSkillMd);
    expect(createHash('sha256').update(priorPreSoloReviewSkillMd, 'utf8').digest('hex')).toBe(
      'e359895d6757e3c5e0c947c681f2de68e489a804f05b3442312d4cabf34b905f',
    );
    const priorPreVisualProofSkillMd = priorPreSoloReviewSkillMd
      .replace(
        'write your clean report template under `scratch/` (e.g. `scratch/report.template.html`), run `pharos impulse embed --dir <out> --into scratch/report.template.html --out scratch/report.html --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId>` (merges `css`, `sectionHtml`, and `script` deterministically, validates locally, and prints only compact `{ outPath, byteLength, sha256 }` so you never pull the ~250 KB player bundle into chat), then on HTTP MCP servers publish via **staged HTML upload** instead of inline `html` or falling back to a rendered MP4: (a) call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, (b) run `curl --fail-with-body -sS -X PUT -H "Content-Type: text/html; charset=utf-8" --data-binary @scratch/report.html "<htmlUploadUrl>"`',
        'write your clean report template locally (e.g. `report.template.html`), run `pharos impulse embed --dir <out> --into report.template.html --out report.html --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId>` (merges `css`, `sectionHtml`, and `script` deterministically, validates locally, and prints only compact `{ outPath, byteLength, sha256 }` so you never pull the ~250 KB player bundle into chat), then on HTTP MCP servers publish via **staged HTML upload** instead of inline `html` or falling back to a rendered MP4: (a) call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, (b) run `curl --fail-with-body -sS -X PUT -H "Content-Type: text/html; charset=utf-8" --data-binary @report.html "<htmlUploadUrl>"`',
      )
      .replace(
        '1. **Visual within 90 words & concrete "how it works" proof:** Place `.kpis`, `<figure data-pharos-diagram="...">`, `<figure data-pharos-chart="...">`, `<svg>`, or `<table>` immediately after `<h1>` and a 1-sentence `<p class="lead">`. Whenever reporting completed features, releases, audits, or refactors, show *how* the deliverable looks and works with concrete visual examples (live captured screenshots, playable `<video>` clips, live working chart/UI examples, `flow`/`sequence` mechanism diagrams, or `.compare` diffs — never just "100% done" track bars or test-count charts; see `references/WRITING-CRAFT.md` §4c).',
        '1. **Visual within 90 words & concrete proof:** Place `.kpis`, `<figure data-pharos-diagram="...">`, `<figure data-pharos-chart="...">`, `<svg>`, or `<table>` immediately after `<h1>` and a 1-sentence `<p class="lead">`. In audit, review, and engineering reports, illustrate key catches and resolutions with concrete visual proof (`dumbbell` before/after metrics, `sequence`/`tree` diagrams, `.compare` rendered diffs, or cropped screenshots) instead of plain text rows.',
      );
    expect(createHash('sha256').update(priorPreVisualProofSkillMd, 'utf8').digest('hex')).toBe(
      'ea9f66d0fa980206ff85360638ac4f8d57e3d0a057dd8a181c1f06644b95e5e4',
    );
    const priorPreSprint3SkillMd = priorPreVisualProofSkillMd.replace(
      '- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell`, `bar`, `line`, `bar-table` — every chart compiles with a built-in `Chart / Table / Sources` switcher and auto-links optional `sources: [{ fileId?, label, note? }]` (see `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b and §11e Visual Routing Matrix; for trade-off & cutline briefs, follow `references/WRITING-CRAFT.md` §4b Decision Audit craft and `examples/09-decision-audit-report.html`).',
      '- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell`, `bar`, `line` — every chart compiles with a built-in `Chart / Table / Sources` switcher and auto-links optional `sources: [{ fileId?, label, note? }]` (full JSON reference in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b).',
    );
    const priorPreBarLineSkillMd = priorPreSprint3SkillMd
      .replace(
        '- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell`, `bar`, `line` — every chart compiles with a built-in `Chart / Table / Sources` switcher and auto-links optional `sources: [{ fileId?, label, note? }]` (full JSON reference in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b).\n- **Two valid payload forms:** wrap JSON in `<script type="application/json">{...}</script>` (recommended) or place raw JSON directly inside `<figure data-pharos-diagram="...">` / `<figure data-pharos-chart="...">`, alongside an optional `<figcaption>`.\n- **Fail-fast validation, local CLI gate & automatic compilation:** Run `pharos check <report.html> --strict` locally (SQLite-free) to verify HTML safety, declarative diagrams/charts, Swiss quality lint, and Impulse video thresholds before publishing. `publish_document` enforces the same checks fail-fast on save (400 error naming the exact field path and known keys if malformed) and compiles charts/diagrams deterministically at serve time into responsive, `html.dark`-aware, click-to-focus inline `<svg>` with zero overlap and zero linter warnings.',
        '- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell` (full JSON reference in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b).\n- **Two valid payload forms:** wrap JSON in `<script type="application/json">{...}</script>` (recommended) or place raw JSON directly inside `<figure data-pharos-diagram="...">` / `<figure data-pharos-chart="...">`, alongside an optional `<figcaption>`.\n- **Fail-fast validation & automatic compilation:** `publish_document` validates every declarative diagram and chart block on save (400 error naming the exact field path and known keys if malformed) and compiles it deterministically at serve time into a responsive, `html.dark`-aware, click-to-focus inline `<svg>` with zero overlap and zero linter warnings.',
      );
    const priorNoSlideshowSkillMd = priorPreBarLineSkillMd
      .replace(
        'If the report is long or multi-section (**`>= 700` words**, or **`>= 4` substantive sections and `>= 450` words**, excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill (see §8) and embed a 45–90s narrated Impulse explainer video near the top (never substitute a declarative `<figure data-pharos-motion>` slideshow — slideshows are disabled and rejected on publish).',
        'If the report is long or multi-section (**`>= 700` words**, or **`>= 4` substantive sections and `>= 450` words**, excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill (see §8 Tier C) and embed a 45–90s narrated Impulse explainer video near the top (falling back to `<figure data-pharos-motion="walkthrough">` if Impulse is unavailable).',
      )
      .replace(
        '- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell` (full JSON reference in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b).\n- **Two valid payload forms:**',
        '- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell` (full JSON reference in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b).\n- **Supported motion presets (`data-pharos-motion`):** `brief`, `walkthrough`, `compare` (timed multi-scene kinetic player with optional synchronized narration audio and poster thumbnail; §11c).\n- **Two valid payload forms:**',
      )
      .replace(
        /## 8\. "Video Brief" Recipe \(Impulse Narrated Video & Rendered Clips\)[\s\S]*?(?=\n\n## 9\. Non-Negotiable Quality Rules)/,
        [
          '## 8. "Video & Motion Brief" Recipe (Kinetic + Rendered + Impulse)',
          '',
          'When a report explains a multi-step flow, before/after contrast, walkthrough, or complex domain better in motion than in static text, choose the right tier (copy-ready template: `examples/08-motion-and-video-brief.html`, full spec in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11c):',
          '',
          '1. **Tier A · Declarative Kinetic Motion Brief (`<figure data-pharos-motion="brief|walkthrough|compare">`) — Zero CSS, Zero JS, Fast:**',
          '   - Ideal for any model (no FFmpeg or Chrome needed). Emit 2–10 timed scenes with `label`, `headline`, optional `body`, `metrics`, `steps`, `compare`, `caption`, `imageFileId`, `fileId`, plus top-level optional `audioFileId` (synchronized narration track) and `posterFileId` (Library card thumbnail).',
          '   - Pharos validates the JSON fail-fast on `publish_document`, compiles a dark-mode-aware Swiss kinetic player (`Play/Pause`, `Prev/Next`, `Restart`, chapter scrubber, keyboard shortcuts, `prefers-reduced-motion` support), auto-links referenced file IDs, and renders Scene 1 cleanly as a Library thumbnail.',
          '2. **Tier B · Rendered Video Brief (`<figure class="video-brief">`) — MP4/WebM + Poster + WebVTT Subtitles:**',
          '   - Register the clip (`fileType: "video"`), optional poster frame (`fileType: "image"`), and optional `.vtt` caption file (`mimeType: "text/vtt"`) via `attach_file`, then stream binary bytes via `HTTP PUT` directly to the returned `uploadUrl` (up to 100 MB, HTTP 206 range streaming; signed on authenticated HTTP hosts so no `PHAROS_AUTH_TOKEN` is needed in bash).',
          '   - Embed `<figure class="video-brief">` (add `ratio-4x3` or `ratio-9x16` if non-16:9) with `<video controls playsinline preload="metadata" poster="/api/files/<posterId>/content">`, `<source src="/api/files/<videoId>/content" type="video/mp4" />`, optional `<track kind="subtitles" srclang="en" label="English" src="/api/files/<vttId>/content" default />`, and clickable `<div class="video-chapters"><button type="button" data-seek="0">...</button></div>`.',
          '   - Pharos automatically signs same-project media/image/VTT URLs inside sandboxed reports (without relaxing `sandbox="allow-scripts"`), enables CORS for `.vtt` tracks, auto-links embedded files into `sourceFileIds`, and displays the video poster thumbnail in Library.',
          '3. **Tier C · Narrated 60fps Interactive Explainer (Impulse — version-following, auto-triggered on long reports):**',
          '   - **Automatic trigger rule:** Whenever you author a **long or multi-section report** (**`>= 700` words**, or **`>= 4` substantive sections and `>= 450` words** — e.g. deep research, roadmap, architecture/security audit, legal/compliance pack, or multi-milestone brief; excluding map boards and short interactive fill-in checklists), **or** whenever the owner asks for a video walkthrough, check whether the live `impulse-pharos-video` skill is installed (kept live-linked via `pharos impulse sync-skill`) or run `pharos impulse status` and confirm it resolves a **local installation** (`source` is `flag`, `env`, `workspace`, `node_modules`, or `path` — **not** `npx`, which would download a package on demand; only run `pharos impulse formats` after confirming a local install). (`publish_document` also returns `videoSuggestion.recommended: true` if a long report ships without a walkthrough.)',
          '   - **Graceful fallback:** If no local Impulse installation is available (for example `pharos impulse status` reports `source: "npx"`) or Chrome/TTS is unavailable in your environment, embed a Tier A declarative `<figure data-pharos-motion="walkthrough">` kinetic brief summarizing the core conclusions instead so the report still scans in under 30 seconds.',
          '   - Build through `pharos impulse build ...` (transparently forwards all flags to your active Impulse checkout, installed package, or `npx impulse-video` so new Impulse releases work automatically). Use `--vibe editorial` for formal briefs, or `--vibe punchy` / `--vibe doomscroll` when the owner requests social/edutainment energy.',
          '   - Register and upload `narration.mp3` (plus a crisp 16:9 poster frame and any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (no shell token required on authenticated HTTP hosts). When **embedding into an existing multi-section report**, write your clean report template locally (e.g. `report.template.html`), run `pharos impulse embed --dir <out> --into report.template.html --out report.html --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId>` (merges `css`, `sectionHtml`, and `script` deterministically, validates locally, and prints only compact `{ outPath, byteLength, sha256 }` so you never pull the ~250 KB player bundle into chat), then on HTTP MCP servers publish via **staged HTML upload** instead of inline `html` or falling back to a rendered MP4: (a) call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, (b) run `curl --fail-with-body -sS -X PUT -H "Content-Type: text/html; charset=utf-8" --data-binary @report.html "<htmlUploadUrl>"`, and (c) finalize with `publish_document` passing full report metadata and `htmlUploadId` instead of `html` (over stdio MCP, pass inline `html` directly or use `<figure data-pharos-motion="walkthrough">`). (Pass `--title "..."` only when generating a standalone video-only brief.) Pharos automatically auto-links embedded narration/assets into `sourceFileIds`, authenticates `/api/files/<id>/content` inside sandboxed reports, skins the player in its fixed `42px` icon-first Swiss rail + floating Settings & Speed dropdown, tracks `data-pharos-impulse-hash` in revision diffs, and shows the poster thumbnail + `Video` badge in Library.',
        ].join('\n'),
      )
      .replace(
        'For long reports (`>= 700` words, or `>= 4` sections and `>= 450` words; excluding map boards and short interactive fill-in checklists), embed a narrated `impulse-pharos-video` walkthrough near the top (never substitute a `<figure data-pharos-motion>` slideshow — slideshows are rejected on publish).',
        'For long reports (`>= 700` words, or `>= 4` sections and `>= 450` words; excluding map boards and short interactive fill-in checklists), embed a narrated `impulse-pharos-video` walkthrough near the top (or `<figure data-pharos-motion="walkthrough">` if Impulse is unavailable).',
      );
    expect(createHash('sha256').update(priorNoSlideshowSkillMd, 'utf8').digest('hex')).toBe(
      '8d8361ce98e926edfef01a0b695c8e78a68c73649fd4a2bd89761def4270ad11',
    );
    const priorPharosFirstSkillMd = priorNoSlideshowSkillMd
      .replace(
        '## 0. Proactive Session Rhythm & Pharos-First Delivery (Once Connected)',
        '## 0. Proactive Session Rhythm (Once Connected)',
      )
      .replace(
        '- **Pharos-First Delivery (overrides chat dumps, standalone HTML, local Markdown reports, and Markdown artifacts):** Never deliver research, audits, architecture reviews, plans, scorecards, specs, or multi-section analyses as a long wall of text in chat, a standalone local `.html` file, a standalone `.md` file, or a client `.md` artifact. Publish directly to Pharos via `publish_document` (register any kept raw files via `attach_file`), post owner trade-offs via `ask_decision`, and keep your chat reply short (3–8 lines pointing to the published Pharos report title). Only skip Pharos writes for trivial one-off Q&A, single-line edits, or when the owner explicitly asks for chat-only output or a local file.',
        '- **Deliver outcomes & choices in Pharos:** Publish research, audits, plans, scorecards, and milestone recaps via `publish_document`, attach key source artifacts via `attach_file`, and post owner trade-offs via `ask_decision` instead of burying them in chat. Skip Pharos noise for trivial one-off Q&A or tiny single-line edits.',
      );
    expect(createHash('sha256').update(priorPharosFirstSkillMd, 'utf8').digest('hex')).toBe(
      '8310627c7608046fd09f8b59763af78ad99fa2d8962925c295f4acb6e560729d',
    );
    const priorMentionTagSkillMd = priorPharosFirstSkillMd.replace(
      'Set `to` to a specific peer agent (`"claude"`, `"gemini"`, `"codex"`, or comma-separated `"claude,codex"`) — or tag them inline with `@claude`, `@reviewers`, `@assignee`, or a custom `@group` — for engineering hand-offs; reserve `"owner"` / `@owner` or `"all"` / `@all` for notes the owner actually needs to read or act on (untagged comments without `to` stay quiet plain notes).',
      'Set `to` to a specific peer agent (`"claude"`, `"gemini"`, `"codex"`) for engineering hand-offs; reserve `"owner"` or `"all"` for notes the owner actually needs to read or act on.',
    );
    expect(createHash('sha256').update(priorMentionTagSkillMd, 'utf8').digest('hex')).toBe(
      'ad1857ddb3513e8334822eba432d31619bab103759f2e0a23ee02bd196d0db1f',
    );
    const priorReviewGateSkillMd = priorMentionTagSkillMd
      .replace(
        '3. Claim a task before editing via `upsert_progress` (`claim: { agent: "<your-name>" }`). When work is ready, hand it off for review (comment addressed to a listed reviewer); tasks with listed `reviewers` can only move to `status: "done"` once reviewer confirmation satisfies `reviewPolicy` (`"any"` by default = ≥1 listed reviewer confirms; `"all"` = every listed reviewer confirms). Independent reviewers confirm via `confirmReview: { reviewer, note? }` (never self-approving as assignee or claimant), and the owner confirms via the Task Details panel in Pharos.',
        '3. Claim a task before editing via `upsert_progress` (`claim: { agent: "<your-name>" }`) and release it (or mark `done`) when finished.',
      )
      .replace(
        'when creating a new `action` task, optionally set `reviewPolicy: "any" | "all"` (defaults to `"any"`), have listed reviewer(s) confirm via `confirmReview: { reviewer, note? }` before transitioning to `done`, and populate `outcomes: [...]` when marking items `done`.',
        'when creating a new `action` task, and populate `outcomes: [...]` when marking items `done`.',
      );
    expect(createHash('sha256').update(priorReviewGateSkillMd, 'utf8').digest('hex')).toBe(
      'f46a04e91d3e3789dafad60cf9e9ebdfb198817e602b64ddd711b576a0f6fe34',
    );
    const priorChecklistRuleSkillMd = priorReviewGateSkillMd
      .replace(
        'excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill (see §8 Tier C)',
        'excluding checklists and map boards), proactively load the `impulse-pharos-video` skill (see §8 Tier C)',
      )
      .replace(
        '; excluding map boards and short interactive fill-in checklists), **or** whenever the owner asks for a video walkthrough',
        '; excluding checklists and map boards), **or** whenever the owner asks for a video walkthrough',
      )
      .replace(
        '; excluding map boards and short interactive fill-in checklists), embed a narrated `impulse-pharos-video` walkthrough near the top',
        '; excluding checklists and boards), embed a narrated `impulse-pharos-video` walkthrough near the top',
      );
    expect(createHash('sha256').update(priorChecklistRuleSkillMd, 'utf8').digest('hex')).toBe(
      'b4b4b8eb27f9e44213947aa78be8f16d5ff436e0f34620baa8bd61f07b40c611',
    );
    const priorStagedHtmlSkillMd = priorChecklistRuleSkillMd.replace(
      '   - Register and upload `narration.mp3` (plus a crisp 16:9 poster frame and any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (no shell token required on authenticated HTTP hosts). When **embedding into an existing multi-section report**, write your clean report template locally (e.g. `report.template.html`), run `pharos impulse embed --dir <out> --into report.template.html --out report.html --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId>` (merges `css`, `sectionHtml`, and `script` deterministically, validates locally, and prints only compact `{ outPath, byteLength, sha256 }` so you never pull the ~250 KB player bundle into chat), then on HTTP MCP servers publish via **staged HTML upload** instead of inline `html` or falling back to a rendered MP4: (a) call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, (b) run `curl --fail-with-body -sS -X PUT -H "Content-Type: text/html; charset=utf-8" --data-binary @report.html "<htmlUploadUrl>"`, and (c) finalize with `publish_document` passing full report metadata and `htmlUploadId` instead of `html` (over stdio MCP, pass inline `html` directly or use `<figure data-pharos-motion="walkthrough">`). (Pass `--title "..."` only when generating a standalone video-only brief.) Pharos automatically auto-links embedded narration/assets into `sourceFileIds`, authenticates `/api/files/<id>/content` inside sandboxed reports, skins the player in its fixed `42px` icon-first Swiss rail + floating Settings & Speed dropdown, tracks `data-pharos-impulse-hash` in revision diffs, and shows the poster thumbnail + `Video` badge in Library.',
      '   - Register and upload `narration.mp3` (plus a crisp 16:9 poster frame and any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (no shell token required on authenticated HTTP hosts). When **embedding into an existing multi-section report**, run `pharos impulse embed --dir <out> --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId>` **without `--title`** (returns fragment JSON `{ css, sectionHtml, script }`), merge `css` into your report\'s `<style>`, place `sectionHtml` right below `.kpis`, and append `script` before `</body>` so all existing report sections stay intact (only pass `--title "..."` when generating a standalone video-only brief). Pharos automatically auto-links embedded narration/assets into `sourceFileIds`, authenticates `/api/files/<id>/content` inside sandboxed reports, skins the player in its fixed `42px` icon-first Swiss rail + floating Settings & Speed dropdown, and shows the poster thumbnail + `Video` badge in Library.',
    );
    expect(createHash('sha256').update(priorStagedHtmlSkillMd, 'utf8').digest('hex')).toBe(
      'ea04cd911e6d91008e69be29c9faa91e17060f5a3dd086b68c4af5637c37f9ee',
    );
    const priorSignedUploadSkillMd = priorStagedHtmlSkillMd
      .replace(
        '  - **Remote `attach_file` & large media (video/audio) note:** when Pharos runs on another machine or inside a container, client-local `sourcePath` paths do not exist on the server host. For small text/images, upload proof copies via `contentText` or `contentBase64`; for **videos (`.mp4`/`.webm`/`.mov`), audio, or large binaries (> 1 MB)**, register metadata with `attach_file` (`fileType: "video" | "audio"`) and stream raw bytes directly via `HTTP PUT` to the **`uploadUrl`** returned by `attach_file` (up to 100 MB via `curl -X PUT --data-binary @clip.mp4 -H "Content-Type: video/mp4" "<uploadUrl>"` — zero base64 token bloat; on authenticated HTTP hosts, `uploadUrl` includes a 5-minute single-use signed `?ut=` token so no `PHAROS_AUTH_TOKEN` is required in your shell). Pharos serves stored media with HTTP 206 byte-range streaming, plays it inline in the file drawer/modal, and allows same-origin `<video controls src="/api/files/<file.id>/content">` embeds in visual reports.',
        '  - **Remote `attach_file` & large media (video/audio) note:** when Pharos runs on another machine or inside a container, client-local `sourcePath` paths do not exist on the server host. For small text/images, upload proof copies via `contentText` or `contentBase64`; for **videos (`.mp4`/`.webm`/`.mov`), audio, or large binaries (> 1 MB)**, register metadata with `attach_file` (`fileType: "video" | "audio"`) and stream bytes directly to `PUT /api/files/<file.id>/content` (up to 100 MB via `curl --data-binary @clip.mp4 -H "Content-Type: video/mp4"` — zero base64 token bloat). Pharos serves stored media with HTTP 206 byte-range streaming, plays it inline in the file drawer/modal, and allows same-origin `<video controls src="/api/files/<file.id>/content">` embeds in visual reports.',
      )
      .replace(
        '   - Register the clip (`fileType: "video"`), optional poster frame (`fileType: "image"`), and optional `.vtt` caption file (`mimeType: "text/vtt"`) via `attach_file`, then stream binary bytes via `HTTP PUT` directly to the returned `uploadUrl` (up to 100 MB, HTTP 206 range streaming; signed on authenticated HTTP hosts so no `PHAROS_AUTH_TOKEN` is needed in bash).',
        '   - Register the clip (`fileType: "video"`), optional poster frame (`fileType: "image"`), and optional `.vtt` caption file (`mimeType: "text/vtt"`) via `attach_file`, then stream binary bytes to `PUT /api/files/<file.id>/content` (up to 100 MB, HTTP 206 range streaming).',
      )
      .replace(
        '   - Register and upload `narration.mp3` (plus a crisp 16:9 poster frame and any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (no shell token required on authenticated HTTP hosts).',
        '   - Register and upload `narration.mp3` (plus a crisp 16:9 poster frame and any `media-spotlight` images) via `attach_file` + `PUT /api/files/<id>/content`.',
      );
    expect(createHash('sha256').update(priorSignedUploadSkillMd, 'utf8').digest('hex')).toBe(
      'f79cb234ac9c6967994fd14a657c6633b02ab04513737082b7c03824ceb2fe74',
    );
    const priorWritingCraftSkillMd = priorSignedUploadSkillMd
      .replace(
        ' If the report is long or multi-section (**`>= 700` words**, or **`>= 4` substantive sections and `>= 450` words**, excluding checklists and map boards), proactively load the `impulse-pharos-video` skill (see §8 Tier C) and embed a 45–90s narrated Impulse explainer video near the top (falling back to `<figure data-pharos-motion="walkthrough">` if Impulse is unavailable).',
        '',
      )
      .replace(
        ' If the response includes `videoSuggestion.recommended: true` and `impulse-pharos-video` is available, generate and embed the narrated Impulse walkthrough and re-publish with the same `id`.',
        '',
      )
      .replace(
        /3\. \*\*Tier C · Narrated 60fps Interactive Explainer \(Impulse — version-following, auto-triggered on long reports\):\*\*[\s\S]*?(?=\n\n## 9\. Non-Negotiable Quality Rules)/,
        [
          '3. **Tier C · Narrated 60fps Interactive Explainer (Impulse — version-following):**',
          '   - When the owner asks for a full narrated animated explainer across Desktop `16:9` / Tablet `4:3` / Mobile `9:16`, load the live `impulse-pharos-video` skill (kept live-linked via `pharos impulse sync-skill`) or run `pharos impulse status` and `pharos impulse formats` to inspect the currently installed Impulse version and formats.',
          '   - Build through `pharos impulse build ...` (transparently forwards all flags to your active Impulse checkout, installed package, or `npx impulse-video` so new Impulse releases work automatically).',
          '   - Register and upload `narration.mp3` (plus optional `desktop_3up.jpg` poster and any `media-spotlight` images) via `attach_file` + `PUT /api/files/<id>/content`, then wrap `pharos_embed.json` via `pharos impulse embed --dir <out> --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId> --title "..."` (or pass `--audio-src` / `--asset-url hero_ui=/api/files/<imgId>/content` at build time and embed inside `<section class="sec" data-pharos-impulse="1" data-pharos-poster="/api/files/<posterId>/content">`). Pharos automatically auto-links embedded narration/assets into `sourceFileIds`, authenticates `/api/files/<id>/content` inside sandboxed reports, and shows the poster thumbnail + `Video` badge in Library.',
        ].join('\n'),
      )
      .replace(
        ' For long reports (`>= 700` words, or `>= 4` sections and `>= 450` words; excluding checklists and boards), embed a narrated `impulse-pharos-video` walkthrough near the top (or `<figure data-pharos-motion="walkthrough">` if Impulse is unavailable).',
        '',
      );
    expect(createHash('sha256').update(priorWritingCraftSkillMd, 'utf8').digest('hex')).toBe(
      '88216c4341c6df3c292dba3b9a7826e8042959759df04c8066a7bed70fb8090c',
    );
    const priorImpulseSkillMd = priorWritingCraftSkillMd
      .replace(
        '6. Author a bespoke, reader-first Swiss-style HTML/CSS/SVG report following `references/WRITING-CRAFT.md` (conclusion-first executive writing, zero "what I did" activity-log narration; also apply any installed writing/editorial skills in your environment alongside Pharos\'s visual grammar) and `references/VISUAL-REPORT-STYLE-GUIDE.md`. Take the look from `examples/07-swiss-base-kit-report.html`, which uses only the kit; examples 03 to 06 show features (a project check, explained terms, fill-in fields, an interactive diagram) and carry their own older styles, so copy their markup, not their CSS. Build every new report on the Swiss Base Kit: put `class="page pharos-editorial"` on `<main>` (or `class="pharos-editorial"` on `<body>`) and use its classes (`.lead`, `.kpis`/`.kpi`, `section.sec`, `.sec-grid`, `aside.side`, `.compare`, `<ol class="steps">`, `.callout`, `.honesty`, `.refs`/`.refs-label`, open `table` with `.num`, `.st`/`.dot`, `details`, `button[data-file-id]`).',
        '6. Author a bespoke, self-contained Swiss-style HTML/CSS/SVG report following `references/VISUAL-REPORT-STYLE-GUIDE.md`. Take the look from `examples/07-swiss-base-kit-report.html`, which uses only the kit; examples 03 to 06 show features (a project check, explained terms, fill-in fields, an interactive diagram) and carry their own older styles, so copy their markup, not their CSS. Build every new report on the Swiss Base Kit: put `class="page pharos-editorial"` on `<main>` (or `class="pharos-editorial"` on `<body>`) and use its classes (`.lead`, `.kpis`/`.kpi`, `section.sec`, `.sec-grid`, `aside.side`, `.compare`, `<ol class="steps">`, `.callout`, `.honesty`, open `table` with `.num`, `.st`/`.dot`, `details`, `button[data-file-id]`).',
      )
      .replace(
        '2. **Cite every attached source cleanly:** If `sourceFileIds` is non-empty, include at least one `<button type="button" data-file-id="...">` in the HTML body. Place single citations inline beside claims, or group 2+ related files inside `<div class="refs"><span class="refs-label">References</span><button type="button" data-file-id="...">…</button></div>` rather than adding a redundant trailing "Sources" section at the bottom of the report.\n3. **Executive brief, never an activity log:** Follow `references/WRITING-CRAFT.md` (and any installed editorial/writing skills) — state conclusions, business/product impact, risks, and trade-offs in `<h1>`, `takeaway`, and `data-section` titles. Put "what I did" checklists, file lists, and test commands in `upsert_progress` `outcomes` or a collapsed `<details>` block rather than main report sections.\n4. **Dark-mode tokens only:** Wrap in `<main class="page pharos-editorial">` and use `html.dark` + CSS variables (`var(--ink)`, `var(--tint)`, `var(--accent)`). Never write `[data-theme="dark"]` or fixed `#fff`/`white`/`#f5f5f5` SVG backgrounds.\n5. **Readable sections & short terms:** Use short conclusion titles on `data-section="..."` (never bare numbers like `"1"`), and keep `data-explain` under 60 chars with the full meaning in `data-tip`. Prefer `<span data-tip="..." data-explain="...">` over `<abbr title="...">` so native browser `title` tooltips never compete with Pharos\'s popover.\n6. **No raw IDs or duplicate ratios:** Never print internal Pharos IDs (`prj_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`) in visible prose or `takeaway`, and never repeat a KPI ratio (`N/M`) inside `<h1>`.',
        '2. **Cite every attached source:** If `sourceFileIds` is non-empty, include at least one `<button type="button" data-file-id="...">` in the HTML body. Place `data-file-id` citations inline beside the claims or figures they support rather than adding a redundant trailing "Sources" section at the bottom of the report.\n3. **Dark-mode tokens only:** Wrap in `<main class="page pharos-editorial">` and use `html.dark` + CSS variables (`var(--ink)`, `var(--tint)`, `var(--accent)`). Never write `[data-theme="dark"]` or fixed `#fff`/`white`/`#f5f5f5` SVG backgrounds.\n4. **Readable sections & short terms:** Use short conclusion titles on `data-section="..."` (never bare numbers like `"1"`), and keep `data-explain` under 60 chars with the full meaning in `data-tip`. Prefer `<span data-tip="..." data-explain="...">` over `<abbr title="...">` so native browser `title` tooltips never compete with Pharos\'s popover.\n5. **No raw IDs or duplicate ratios:** Never print internal Pharos IDs (`prj_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`) in visible prose or `takeaway`, and never repeat a KPI ratio (`N/M`) inside `<h1>`.',
      );
    expect(createHash('sha256').update(priorImpulseSkillMd, 'utf8').digest('hex')).toBe(
      '5d70d46e80ece6f0e1005a3f67f0afe21a879a481596989e28d2c7d637e4a0df',
    );
    const mainSkillMd = priorImpulseSkillMd
      .replace(
        'description: Proactively orient sessions, track project milestones and blockers, publish calm visual HTML/SVG reports, attach reference files, and surface owner decisions in Pharos via its 7-tool MCP server. Use automatically once Pharos is connected whenever doing substantive multi-step work, completing research/audits/plans/milestones, or facing a choice that needs owner input.',
        'description: Publish visual progress updates, bespoke self-contained HTML/SVG reports, attached local reference files, and structured decision cards to a local Pharos v2 workspace via its 7-tool MCP server. Use when checking Pharos report requests, updating project milestones/blockers, publishing visual briefs, or posting owner decisions.',
      )
      .replace(/## 0\. Proactive Session Rhythm \(Once Connected\)[\s\S]*?(?=## 1\. Connecting to Pharos v2 MCP)/, '')
      .replace(
        '- **Supported motion presets (`data-pharos-motion`):** `brief`, `walkthrough`, `compare` (timed multi-scene kinetic player with optional synchronized narration audio and poster thumbnail; §11c).\n',
        '',
      )
      .replace(
        /## 8\. "Video & Motion Brief" Recipe \(Kinetic \+ Rendered \+ Impulse\)[\s\S]*?## 9\. Non-Negotiable Quality Rules/,
        '## 8. Non-Negotiable Quality Rules',
      );
    expect(createHash('sha256').update(mainSkillMd, 'utf8').digest('hex')).toBe(
      '3ad66032215a836b8e317ece44bca6de1d31738202e426ea088057e8518d0d21',
    );
    writeFileSync(join(mainPluginDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(mainSkillDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(mainSkillDir, 'SKILL.md'), mainSkillMd);

    // Upgrade replaces legacy main SKILL.md with the new proactive SKILL.md and records manifest
    runSetupCommand({
      userHome: mainHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(readFileSync(join(mainSkillDir, 'SKILL.md'), 'utf8')).toContain(
      '## 0. Proactive Session Rhythm',
    );
    expect(readFileSync(join(mainSkillDir, '.pharos-managed'), 'utf8')).toContain(
      'managed-file: SKILL.md',
    );
    expect(readFileSync(join(mainSkillDir, '.pharos-managed'), 'utf8')).toContain(
      'managed-file: references/WRITING-CRAFT.md',
    );

    // Also verify upgrading an untouched legacy installation carrying all three prior files (SKILL.md + VISUAL-REPORT-STYLE-GUIDE.md + WRITING-CRAFT.md)
    const priorBundleHome = makeTempDir('pharos-prior-bundle-upgrade-');
    const priorBundlePluginDir = join(priorBundleHome, '.gemini', 'config', 'plugins', 'pharos');
    const priorBundleSkillDir = join(priorBundlePluginDir, 'skills', 'pharos-reporter');
    mkdirSync(join(priorBundleSkillDir, 'references'), { recursive: true });
    const currentStyleGuide = readFileSync(
      join(skillDir, 'references', 'VISUAL-REPORT-STYLE-GUIDE.md'),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const priorPreSprint3StyleGuide = currentStyleGuide
      .replace(
        'All 9 declarative chart types (every compiled chart automatically includes a built-in `Chart / Table / Sources` switcher derived from the same canonical spec):',
        'All 8 declarative chart types (every compiled chart automatically includes a built-in `Chart / Table / Sources` switcher derived from the same canonical spec):',
      )
      .replace(
        "\n| `bar-table`         | `rows: [{ label, value }]` (alias `items` accepted)                                                   | Ranked Swiss table with proportional inline bars; `labelHeading`, `valueHeading`, `extraColumns: [...]` (≤ 3), `row.extra: [...]`, `sort`: `desc` \\| `asc` \\| `input`, `max` (> 0); `unit` / `prefix` / `suffix`      | ≤ 24 rows, ≤ 3 extra columns              |",
        '',
      )
      .replace(
        'All 9 types accept an optional top-level `title` (rendered above the chart and used as SVG `aria-label`; otherwise `<figcaption>` text is used) and optional `sources: [{ fileId?, label, note? }]` (≤ 12 entries; `fileId` auto-links into `sourceFileIds` and opens in the Pharos file viewer from the `Sources` tab). Clicking or pressing `Enter`/`Space` on any bar, line series, bar-table row, node, flow ribbon, scatter point, swimlane step, schedule bar, or dumbbell row focuses it (and its connected upstream/downstream path); clicking again or pressing `Escape` resets. Declarative charts count as visual elements in Pharos\'s quality linter just like inline `<svg>`.',
        'All 8 types accept an optional top-level `title` (rendered above the chart and used as SVG `aria-label`; otherwise `<figcaption>` text is used) and optional `sources: [{ fileId?, label, note? }]` (≤ 12 entries; `fileId` auto-links into `sourceFileIds` and opens in the Pharos file viewer from the `Sources` tab). Clicking or pressing `Enter`/`Space` on any bar, line series, node, flow ribbon, scatter point, swimlane step, schedule bar, or dumbbell row focuses it (and its connected upstream/downstream path); clicking again or pressing `Escape` resets. Declarative charts count as visual elements in Pharos\'s quality linter just like inline `<svg>`.',
      )
      .replace(
        /## 11e\. Visual Routing Matrix[\s\S]*?(?=## 12\. Embedded illustrations and images)/,
        '',
      );
    const priorPreBarLineStyleGuide = priorPreSprint3StyleGuide
      .replace(
        'All 8 declarative chart types (every compiled chart automatically includes a built-in `Chart / Table / Sources` switcher derived from the same canonical spec):',
        'All 6 declarative chart types:',
      )
      .replace(
        "\n| `bar`               | `items: [{ label, value }]` **or** `categories: [...]` + `series: [{ label, values }]`                | `orientation`: `vertical` (default) \\| `horizontal`; `mode`: `grouped` (default) \\| `stacked`; `target: { value, label?, tone? }`; direct value labels at bar ends; `unit` / `prefix` / `suffix`                      | ≤ 24 items, ≤ 16 categories, ≤ 4 series   |\n| `line`              | `xLabels: [...]` (alias `labels`), `series: [{ label, values }]` (`null` creates gaps)                | Direct end-of-line series labels (zero detached legend box); `series.style`: `solid` \\| `dashed`; `area: true` (single-series tint); `yMin` / `yMax`; `target: { value, label?, tone? }`; `unit` / `prefix` / `suffix` | ≤ 36 X points, ≤ 4 series                 |",
        '',
      )
      .replace(
        'All 8 types accept an optional top-level `title` (rendered above the chart and used as SVG `aria-label`; otherwise `<figcaption>` text is used) and optional `sources: [{ fileId?, label, note? }]` (≤ 12 entries; `fileId` auto-links into `sourceFileIds` and opens in the Pharos file viewer from the `Sources` tab). Clicking or pressing `Enter`/`Space` on any bar, line series, node, flow ribbon, scatter point, swimlane step, schedule bar, or dumbbell row focuses it (and its connected upstream/downstream path); clicking again or pressing `Escape` resets. Declarative charts count as visual elements in Pharos\'s quality linter just like inline `<svg>`.',
        'All 6 types accept an optional top-level `title` (used as SVG `aria-label`; otherwise `<figcaption>` text is used). Clicking or pressing `Enter`/`Space` on any bar, node, flow ribbon, scatter point, swimlane step, schedule bar, or dumbbell row focuses it (and its connected upstream/downstream path); clicking again or pressing `Escape` resets. Declarative charts count as visual elements in Pharos\'s quality linter just like inline `<svg>`.',
      )
      .replace(
        '## 13. Checks Pharos runs\n\nBefore calling `publish_document`, you can run `pharos check <report.html> --takeaway "..." --strict` locally (SQLite-free; add `--json` for structured output) to execute the exact same validation, declarative compilation, quality lint, and Impulse video-threshold checks.\n\n`publish_document` **rejects** a report that has:',
        '## 13. Checks Pharos runs\n\n`publish_document` **rejects** a report that has:',
      );
    const priorNoSlideshowStyleGuide = priorPreBarLineStyleGuide
      .replace(
        /## 11c\. Impulse narrated explainers & rendered video briefs \(\`\.video-brief\`\)[\s\S]*?(?=### Rendered video brief)/,
        [
          '## 11c. Declarative motion briefs (`<figure data-pharos-motion="...">`) & video briefs (`.video-brief`)',
          '',
          'Use a **Motion Brief** or **Video Brief** when timed sequencing, before/after contrast, or a recorded demo communicates faster than static charts. Full example to copy: `examples/08-motion-and-video-brief.html`.',
          '',
          '### Declarative kinetic motion brief (`<figure data-pharos-motion="brief|walkthrough|compare">`)',
          '',
          'Pharos validates the JSON strictly on `publish_document` and compiles it deterministically into a dark-mode-aware Swiss kinetic player (`Play/Pause`, `Prev/Next`, `Restart`, chapter jump buttons, progress rail, keyboard `Space`/`ArrowLeft`/`ArrowRight`, `prefers-reduced-motion` support, and optional synchronized `<audio>` narration).',
          '',
          '```html',
          '<figure data-pharos-motion="brief">',
          '  <script type="application/json">',
          '    {',
          '      "title": "Why Pharos replaces monolithic chat logs",',
          '      "aspect": "16:9",',
          '      "scenes": [',
          '        {',
          '          "label": "Problem",',
          '          "headline": "Questions create questions until decisions vanish in chat",',
          '          "durationSec": 5,',
          '          "tone": "warn",',
          '          "metrics": [',
          '            { "value": "42", "label": "Messages per feature", "tone": "warn" },',
          '            { "value": "0", "label": "Anchored decisions", "tone": "danger" }',
          '          ]',
          '        },',
          '        {',
          '          "label": "Shift",',
          '          "headline": "Pharos separates live plans, visual briefs, and 1-click choices",',
          '          "durationSec": 6,',
          '          "tone": "accent",',
          '          "compare": {',
          '            "leftTitle": "Chat only",',
          '            "leftItems": ["Buried links", "Re-reading walls of text"],',
          '            "rightTitle": "With Pharos",',
          '            "rightItems": ["Calm visual briefs", "Signed-off decisions"]',
          '          }',
          '        }',
          '      ]',
          '    }',
          '  </script>',
          '  <figcaption>FIG. 3 · 11-second kinetic recap · press Space or click any chapter</figcaption>',
          '</figure>',
          '```',
          '',
          '| Field | Required | Notes & limits |',
          '| :---- | :------- | :------------- |',
          '| `data-pharos-motion` | yes | `brief` \\| `walkthrough` \\| `compare` (`compare` requires at least one scene with `compare`) |',
          '| `scenes` | yes | 2–10 scenes. Each scene requires `label` (≤ 44 chars) and `headline` (≤ 120 chars) |',
          '| `title`, `subtitle`, `aspect`, `loop`, `autoplay` | optional | `aspect`: `16:9` (default) \\| `4:3` \\| `16:10`. `autoplay` is automatically suppressed under `prefers-reduced-motion: reduce` |',
          '| `audioFileId`, `posterFileId` | optional | Pharos file IDs in the same project; auto-linked into `sourceFileIds` and signed securely inside sandboxed reports |',
          '| Scene fields | optional | `durationSec` (2–30, default 5), `tone` (`neutral`\\|`accent`\\|`warn`\\|`danger`\\|`ok`), `kind` (`statement`\\|`metrics`\\|`steps`\\|`compare`\\|`quote`), `body`, `metrics` (≤ 4), `steps` (≤ 5), `compare` (≤ 5 items/side), `caption`, `imageFileId`, `imageAlt`, `fileId`, `fileLabel` |',
          '',
          '',
        ].join('\n'),
      )
      .replace(
        '- **When to invoke automatically:** Whenever a narrative report reaches **`>= 700` words** or **`>= 4` substantive sections with `>= 450` words** (excluding `board` kinds and short interactive `data-field` checklists under 700 words), load `impulse-pharos-video` or run `pharos impulse status` and verify it resolves a **local installation** (`source` is `flag`, `env`, `workspace`, `node_modules`, or `path` — **not** `npx`). Build and embed a 45–90s narrated walkthrough of the report\'s core conclusions right at the top; if no local install or Chrome/TTS is available, attach a rendered `<video>` clip or keep crisp static diagrams/charts — **never** emit `<figure data-pharos-motion>` slideshows (rejected on publish). (`publish_document` also surfaces a non-blocking `videoSuggestion` payload when a long report is published without a real video or Impulse walkthrough.)',
        '- **When to invoke automatically:** Whenever a narrative report reaches **`>= 700` words** or **`>= 4` substantive sections with `>= 450` words** (excluding `board` kinds and short interactive `data-field` checklists under 700 words), check whether `impulse-pharos-video` is installed or run `pharos impulse status` and verify it resolves a **local installation** (`source` is `flag`, `env`, `workspace`, `node_modules`, or `path` — **not** `npx`). If available locally, load `impulse-pharos-video` and embed a 45–90s narrated walkthrough of the report\'s core conclusions right at the top; if `status` falls back to `npx` (no local install) or Chrome/TTS is unavailable, embed a declarative `<figure data-pharos-motion="walkthrough">` kinetic brief instead without triggering an unexpected package download. (`publish_document` also surfaces a non-blocking `videoSuggestion` payload when a long report is published without a walkthrough.)',
      )
      .replace(
        '- `<iframe>`, `<object>`, `<embed>`, `<base>`, `<meta http-equiv="refresh">`, or declarative `<figure data-pharos-motion>` / `data-pharos-mo` slideshows;',
        '- `<iframe>`, `<object>`, `<embed>`, `<base>` or `<meta http-equiv="refresh">`;',
      );
    expect(createHash('sha256').update(priorNoSlideshowStyleGuide, 'utf8').digest('hex')).toBe(
      '99ab45e8d790f71d4c117d4283929256afccc5e02bda79574236447bc25d8fb7',
    );
    const priorChecklistRuleStyleGuide = priorNoSlideshowStyleGuide.replace(
      '(excluding `board` kinds and short interactive `data-field` checklists under 700 words), check whether `impulse-pharos-video` is installed',
      '(excluding `checklist` and `board` kinds), check whether `impulse-pharos-video` is installed',
    );
    expect(createHash('sha256').update(priorChecklistRuleStyleGuide, 'utf8').digest('hex')).toBe(
      'a979dedc63910cba38d6c288a4e61ae6013d4fa0f53ae3787aaa808183f9bfa9',
    );
    const priorStagedHtmlStyleGuide = priorChecklistRuleStyleGuide.replace(
      '- Upload `narration.mp3` (and a crisp 16:9 poster plus any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (signed on authenticated hosts — no shell token required). When **embedding inside an existing multi-section report**, write your report HTML template to disk (optionally placing `<!-- pharos:impulse-styles -->`, `<!-- pharos:impulse walkthrough -->`, and `<!-- pharos:impulse-scripts -->` markers, or letting Pharos insert cleanly below `.kpis`), run `pharos impulse embed --dir ./dist/video --into ./report.template.html --out ./report.html --audio-file-id <audioId> --poster-file-id <posterId> --asset-file-id hero_ui=<imgId>` (prints only compact `{ outPath, byteLength, sha256, impulseHash, valid: true }` without dumping ~250 KB of JS into context), and on HTTP MCP servers publish via **staged HTML upload**: call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, stream `./report.html` via `HTTP PUT` (`Content-Type: text/html; charset=utf-8`) to `htmlUploadUrl`, and finalize with `publish_document` using `htmlUploadId` instead of inline `html` (over stdio MCP, pass inline `html` directly). Pass `--title "..."` only when generating a standalone video-only report.\n- Pharos auto-links `DATA.audioSrc`, `DATA.assets`, and `data-pharos-poster` into `sourceFileIds`, signs all same-project media URLs inside the opaque report sandbox, tracks `data-pharos-impulse-hash` in structural revision diffs, passes `lintVisualReportHtml` with `0` warnings, and renders the poster + `Video` badge in Library.',
      '- Upload `narration.mp3` (and a crisp 16:9 poster plus any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (signed on authenticated hosts — no shell token required). When **embedding inside an existing multi-section report**, run `pharos impulse embed --dir ./dist/video --audio-file-id <audioId> --poster-file-id <posterId> --asset-file-id hero_ui=<imgId>` **without `--title`** (returns fragment JSON `{ css, sectionHtml, script }`), merge `css` into `<style>`, place `sectionHtml` right below `.kpis`, and place `script` before `</body>` while keeping all existing report sections intact. Pass `--title "..."` only when generating a standalone video-only report.\n- Pharos auto-links `DATA.audioSrc`, `DATA.assets`, and `data-pharos-poster` into `sourceFileIds`, signs all same-project media URLs inside the opaque report sandbox, passes `lintVisualReportHtml` with `0` warnings, and renders the poster + `Video` badge in Library.',
    );
    expect(createHash('sha256').update(priorStagedHtmlStyleGuide, 'utf8').digest('hex')).toBe(
      '2d7c7a6512f26063ca089006a295b62ab59db6a564e7fa50b6523d06d8669387',
    );
    const priorSignedUploadStyleGuide = priorStagedHtmlStyleGuide
      .replace(
        'Attach `.mp4`/`.webm` (`fileType: "video"`), poster `.webp`/`.png` (`fileType: "image"`), and optional `.vtt` captions (`mimeType: "text/vtt"`), stream bytes via `HTTP PUT` directly to each returned `uploadUrl` (signed on authenticated hosts), and embed:',
        'Attach `.mp4`/`.webm` (`fileType: "video"`), poster `.webp`/`.png` (`fileType: "image"`), and optional `.vtt` captions (`mimeType: "text/vtt"`), stream bytes via `PUT /api/files/<id>/content`, and embed:',
      )
      .replace(
        '- Upload `narration.mp3` (and a crisp 16:9 poster plus any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (signed on authenticated hosts — no shell token required).',
        '- Upload `narration.mp3` (and a crisp 16:9 poster plus any `media-spotlight` images) via `attach_file` + `PUT /api/files/<id>/content`.',
      );
    expect(createHash('sha256').update(priorSignedUploadStyleGuide, 'utf8').digest('hex')).toBe(
      '851fc577d0dfe3d70e65cdb0c920b18e6526d778e4806ee2c8491bc003cf6069',
    );
    const priorStyleGuide = priorSignedUploadStyleGuide.replace(
      /### Impulse narrated explainer embed \(version-following, auto-triggered on long reports\)[\s\S]*?(?=\n\n## 11d\. Bespoke hand-coded interactive diagrams)/,
      [
        '### Impulse narrated explainer embed (version-following)',
        '',
        'Pharos integrates with the companion **Impulse** engine dynamically without pinning an Impulse version:',
        '',
        '- Run `pharos impulse status` and `pharos impulse formats` to inspect the active Impulse version and available native formats (`PHAROS_IMPULSE_DIR`, sibling `../impulse`, installed `impulse-video`, or `npx impulse-video`).',
        '- Run `pharos impulse sync-skill` once to live-link Impulse\'s `impulse-pharos-video` skill into local agent skill directories so every Impulse upgrade is picked up automatically.',
        '- Build via `pharos impulse build --input topic.json --out ./dist/video ...` (all flags pass through verbatim to the active Impulse version).',
        '- Upload `narration.mp3` (and optional `desktop_3up.jpg` poster plus any `media-spotlight` images) via `attach_file` + `PUT /api/files/<id>/content`, then run `pharos impulse embed --dir ./dist/video --audio-file-id <audioId> --poster-file-id <posterId> --asset-file-id hero_ui=<imgId> --title "..."` (repeatable `--asset-file-id key=<id>`, or pass `--audio-src` / `--asset-url key=/api/files/<id>/content` directly to `pharos impulse build`) or wrap `pharos_embed.json` in `<section class="sec" data-section="Video Walkthrough" data-pharos-impulse="1" data-pharos-poster="/api/files/<posterId>/content">`.',
        '- Pharos auto-links `DATA.audioSrc`, `DATA.assets`, and `data-pharos-poster` into `sourceFileIds`, signs all same-project media URLs inside the opaque report sandbox, passes `lintVisualReportHtml` with `0` warnings, and renders the poster + `Video` badge in Library.',
        '- **Unified Swiss player chrome (automatic):** Pharos automatically skins Impulse embeds (and optional semantic `data-pharos-player="impulse"` / `data-pharos-player-slot="stage|controls|play|rate|scrub|time|chapters|toolbar|meta|hud"` hooks) to match Motion Brief and Video Brief — flush hairline stage + transport rail (`Play`, hairline scrubber, tabular time, quiet `1x` speed + `Options` toggle), developer viewport/SFX/X-Ray/QA controls tucked inside a collapsed `Options` drawer by default, and a crisp hairline numbered section index (`01 Title`, switching to 2 columns at 6+ scenes on desktop) with layout bracket tags stripped from visible labels.',
      ].join('\n'),
    );
    expect(createHash('sha256').update(priorStyleGuide, 'utf8').digest('hex')).toBe(
      'c9d1707dcc39df50ab60305df792269639fdf95e2e7122c37872334e1e3c2ac2',
    );
    const currentWritingCraft = readFileSync(
      join(skillDir, 'references', 'WRITING-CRAFT.md'),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const priorPreVisualProofWritingCraft = currentWritingCraft
      .replace(
        /## 4c\. Visual Completion Proof \(Show How It Works, Not Just Numbers Done\)[\s\S]*?(?=## 5\. The 10-Second Pre-Publish Reader Check)/,
        '',
      )
      .replace(
        '\n7. **If reporting something completed/shipped:** Does the brief *show* how the deliverable looks or works (live screenshots, playable media, live working examples, or mechanism diagrams) rather than relying only on 100%-done progress bars or test-count charts?',
        '',
      );
    expect(createHash('sha256').update(priorPreVisualProofWritingCraft, 'utf8').digest('hex')).toBe(
      '3e1b5165211171dd9571573d389093a97b4421ebdebb58ffc65fb81634cd375a',
    );
    const priorPreSprint3WritingCraft = priorPreVisualProofWritingCraft.replace(
      /## 4b\. Decision Audit Executive Craft[\s\S]*?(?=## 5\. The 10-Second Pre-Publish Reader Check)/,
      '',
    );
    const priorNoSlideshowWritingCraft = priorPreSprint3WritingCraft
      .replace(
        '(never substitute a declarative `<figure data-pharos-motion>` slideshow — slideshows are disabled and rejected on publish).',
        '(fall back to `<figure data-pharos-motion="walkthrough">` if Impulse is unavailable).',
      )
      .replace(
        '(never a `<figure data-pharos-motion>` slideshow, which is rejected on publish)',
        '(or `<figure data-pharos-motion="walkthrough">` if Impulse isn\'t installed)',
      );
    expect(createHash('sha256').update(priorNoSlideshowWritingCraft, 'utf8').digest('hex')).toBe(
      'b49d6e54819a45abac110ced7b327abc89fbf7115cd873396f35482f4fb5fcef',
    );
    const priorChecklistRuleWritingCraft = priorNoSlideshowWritingCraft.replace(
      '(excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill',
      '(excluding checklists and map boards), proactively load the `impulse-pharos-video` skill',
    );
    expect(createHash('sha256').update(priorChecklistRuleWritingCraft, 'utf8').digest('hex')).toBe(
      '795f2ee92facabe4b6e2a6bd2aa394703103ac77d7e159c57dbc418e7213fa2f',
    );
    const priorWritingCraft = priorChecklistRuleWritingCraft
      .replace(
        '\n6. **Narrated Impulse walkthrough on long briefs (`>= 700` words, or `>= 4` sections and `>= 450` words):** When a report grows long enough that skimming takes more than 2 minutes (excluding checklists and map boards), proactively load the `impulse-pharos-video` skill and embed a 45–90s narrated Impulse explainer video right beneath the KPI strip so the owner can grasp the whole argument in one minute before diving into sections (fall back to `<figure data-pharos-motion="walkthrough">` if Impulse is unavailable).',
        '',
      )
      .replace(
        '\n6. **If the report is long (`>= 700` words, or `>= 4` sections and `>= 450` words):** Did you open with a narrated `impulse-pharos-video` walkthrough (or `<figure data-pharos-motion="walkthrough">` if Impulse isn\'t installed) so the owner can grasp the brief in under 90 seconds?',
        '',
      );
    expect(createHash('sha256').update(priorWritingCraft, 'utf8').digest('hex')).toBe(
      '351a0c7f97728b70a3bbb871d7ca2b0a4a777aa92769f2c6a761c990442c8e48',
    );
    writeFileSync(join(priorBundlePluginDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(priorBundleSkillDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(priorBundleSkillDir, 'SKILL.md'), priorWritingCraftSkillMd);
    writeFileSync(
      join(priorBundleSkillDir, 'references', 'VISUAL-REPORT-STYLE-GUIDE.md'),
      priorStyleGuide,
    );
    writeFileSync(join(priorBundleSkillDir, 'references', 'WRITING-CRAFT.md'), priorWritingCraft);
    runSetupCommand({
      userHome: priorBundleHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(readFileSync(join(priorBundleSkillDir, 'SKILL.md'), 'utf8')).toContain(
      'auto-triggered on long reports',
    );
    expect(
      readFileSync(join(priorBundleSkillDir, 'references', 'VISUAL-REPORT-STYLE-GUIDE.md'), 'utf8'),
    ).toContain('fixed `42px` icon-first transport rail');
    expect(
      readFileSync(join(priorBundleSkillDir, 'references', 'WRITING-CRAFT.md'), 'utf8'),
    ).toContain('Narrated Impulse walkthrough on long briefs');

    // Also verify upgrading an untouched pre-video-kit proactive SKILL.md (digest 8c4a6dc2...)
    const preVideoSkillMd = priorImpulseSkillMd
      .replace(
        '- **Supported motion presets (`data-pharos-motion`):** `brief`, `walkthrough`, `compare` (timed multi-scene kinetic player with optional synchronized narration audio and poster thumbnail; §11c).\n',
        '',
      )
      .replace(
        /## 8\. "Video & Motion Brief" Recipe \(Kinetic \+ Rendered \+ Impulse\)[\s\S]*?## 9\. Non-Negotiable Quality Rules/,
        '## 8. Non-Negotiable Quality Rules',
      );
    expect(createHash('sha256').update(preVideoSkillMd, 'utf8').digest('hex')).toBe(
      '8c4a6dc22aa433d8ccae8475e654295eedb68763316e631684b8b4f757947e48',
    );
    const preVideoHome = makeTempDir('pharos-prevideo-upgrade-');
    const preVideoPluginDir = join(preVideoHome, '.gemini', 'config', 'plugins', 'pharos');
    const preVideoSkillDir = join(preVideoPluginDir, 'skills', 'pharos-reporter');
    mkdirSync(preVideoSkillDir, { recursive: true });
    writeFileSync(join(preVideoPluginDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(preVideoSkillDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(preVideoSkillDir, 'SKILL.md'), preVideoSkillMd);
    runSetupCommand({
      userHome: preVideoHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(readFileSync(join(preVideoSkillDir, 'SKILL.md'), 'utf8')).toContain(
      '## 8. "Video Brief" Recipe',
    );

    // Uninstall removes upgraded skill and clean plugin dir completely; reinstall succeeds cleanly
    runSetupCommand({
      userHome: mainHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(existsSync(mainPluginDir)).toBe(false);
    runSetupCommand({
      userHome: mainHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(readFileSync(join(mainSkillDir, 'SKILL.md'), 'utf8')).toContain(
      '## 0. Proactive Session Rhythm',
    );

    // 2. Source bundle validation rejects a directory named SKILL.md and broken nested bundle entries BEFORE any client mutation
    const dirSkillMdBundle = makeTempDir('pharos-dir-skillmd-');
    mkdirSync(join(dirSkillMdBundle, 'SKILL.md'), { recursive: true });
    expect(() => resolveBundledSkillDir(dirSkillMdBundle)).toThrow(/regular SKILL\.md/i);

    const brokenBundle = makeTempDir('pharos-broken-bundle-');
    writeFileSync(join(brokenBundle, 'SKILL.md'), '# Skill\n');
    symlinkSync(join(brokenBundle, 'does-not-exist.md'), join(brokenBundle, 'dangling.md'));
    const untouchedHome = makeTempDir('pharos-untouched-bundle-fail-');
    mkdirSync(join(untouchedHome, '.gemini', 'config'), { recursive: true });
    expect(() =>
      runSetupCommand({
        userHome: untouchedHome,
        agents: ['antigravity'],
        skillSourceDir: brokenBundle,
      }),
    ).toThrow();
    expect(existsSync(join(untouchedHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    // 3. Distinct backup destination validation catches non-regular target slots on BOTH --dry-run and live runs before mutating earlier clients
    const badDistinctHome = makeTempDir('pharos-bad-distinct-bak-');
    mkdirSync(join(badDistinctHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(badDistinctHome, '.claude'), { recursive: true });
    const claudeSettingsPath = join(badDistinctHome, '.claude', 'settings.json');
    const currentSettingsRaw = '{"permissions":{"allow":["Bash(git status)"]}}\n';
    writeFileSync(claudeSettingsPath, currentSettingsRaw);
    writeFileSync(`${claudeSettingsPath}.pre-pharos.bak`, '{"permissions":{}}\n');
    const expectedDigest = createHash('sha256')
      .update(Buffer.from(currentSettingsRaw, 'utf8'))
      .digest('hex')
      .slice(0, 8);
    // Occupy the exact distinct backup slot with a directory
    mkdirSync(`${claudeSettingsPath}.pre-pharos-removed-${expectedDigest}.bak`, { recursive: true });
    expect(() =>
      runSetupCommand({
        userHome: badDistinctHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
        dryRun: true,
      }),
    ).toThrow(/non-regular backup file/i);
    expect(() =>
      runSetupCommand({
        userHome: badDistinctHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/non-regular backup file/i);
    expect(existsSync(join(badDistinctHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

    // 4. Claude hook health distinguishes startup applicability (including anchored regexes) from non-startup matchers
    const matcherHome = makeTempDir('pharos-claude-matcher-health-');
    const hooksDir = join(matcherHome, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    const scriptPath = join(hooksDir, 'pharos-session-orient.mjs');
    const turnCuePath = join(hooksDir, 'pharos-turn-cue.mjs');
    const preToolPath = join(hooksDir, 'pharos-pretool-guard.mjs');
    const stopPath = join(hooksDir, 'pharos-delivery-guard.mjs');
    const settingsPath = join(matcherHome, '.claude', 'settings.json');
    for (const p of [scriptPath, turnCuePath, preToolPath, stopPath]) {
      writeFileSync(p, '#!/usr/bin/env node\n// pharos-managed-hook\n');
    }

    const baseOtherClaudeHooks = {
      UserPromptSubmit: [
        { matcher: '*', hooks: [{ type: 'command', command: formatShellNodeCommand(turnCuePath), timeout: 5 }] },
      ],
      PreToolUse: [
        { matcher: 'Write|Bash', hooks: [{ type: 'command', command: formatShellNodeCommand(preToolPath), timeout: 5 }] },
      ],
      Stop: [
        { hooks: [{ type: 'command', command: formatShellNodeCommand(stopPath), timeout: 5 }] },
      ],
    };

    // Partial install (SessionStart only, missing newer 4-layer hooks) reports unregistered so upgrade is surfaced
    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              matcher: 'startup',
              hooks: [{ type: 'command', command: formatShellNodeCommand(scriptPath), timeout: 5 }],
            },
          ],
        },
      }),
    );
    expect(inspectLocalAgentSetup(matcherHome).hooks.claude?.status).toBe('unregistered');

    for (const nonStartupMatcher of ['resume', '^resume$', 'compact|clear']) {
      writeFileSync(
        settingsPath,
        JSON.stringify({
          hooks: {
            SessionStart: [
              {
                matcher: nonStartupMatcher,
                hooks: [{ type: 'command', command: formatShellNodeCommand(scriptPath), timeout: 5 }],
              },
            ],
            ...baseOtherClaudeHooks,
          },
        }),
      );
      expect(inspectLocalAgentSetup(matcherHome).hooks.claude?.status).toBe('unregistered');
    }

    for (const startupMatcher of ['startup', 'startup|resume', '^startup$', '^(startup|resume)$', '.*', '*']) {
      writeFileSync(
        settingsPath,
        JSON.stringify({
          hooks: {
            SessionStart: [
              {
                matcher: startupMatcher,
                hooks: [{ type: 'command', command: formatShellNodeCommand(scriptPath), timeout: 5 }],
              },
            ],
            ...baseOtherClaudeHooks,
          },
        }),
      );
      expect(inspectLocalAgentSetup(matcherHome).hooks.claude?.status).toBe('installed');
    }

    // 5. Unreadable source file fails upfront BEFORE any client mutation (including --dry-run)
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const unreadableBundle = makeTempDir('pharos-unreadable-bundle-');
      writeFileSync(join(unreadableBundle, 'SKILL.md'), '# Skill\n');
      const secretAsset = join(unreadableBundle, 'unreadable.md');
      writeFileSync(secretAsset, '# Locked\n');
      chmodSync(secretAsset, 0o000);
      const unreadHome = makeTempDir('pharos-unreadable-home-');
      mkdirSync(join(unreadHome, '.gemini', 'config'), { recursive: true });
      try {
        expect(() =>
          runSetupCommand({
            userHome: unreadHome,
            agents: ['antigravity'],
            skillSourceDir: unreadableBundle,
            dryRun: true,
          }),
        ).toThrow();
        expect(() =>
          runSetupCommand({
            userHome: unreadHome,
            agents: ['antigravity'],
            skillSourceDir: unreadableBundle,
          }),
        ).toThrow();
        expect(existsSync(join(unreadHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);
      } finally {
        chmodSync(secretAsset, 0o600);
      }
    }

    // 6. Failed legacy inventory resolution preserves BOTH nested AND parent Antigravity .pharos-managed markers
    //    so a subsequent uninstall with a valid bundle cleans up completely!
    const legacyBrokenHome = makeTempDir('pharos-legacy-broken-inv-');
    const legacyAgyPlugin = join(legacyBrokenHome, '.gemini', 'config', 'plugins', 'pharos');
    const legacyAgySkill = join(legacyAgyPlugin, 'skills', 'pharos-reporter');
    mkdirSync(legacyAgySkill, { recursive: true });
    writeFileSync(join(legacyAgyPlugin, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(legacyAgySkill, '.pharos-managed'), 'Managed by `pharos setup`.\n');
    writeFileSync(join(legacyAgySkill, 'SKILL.md'), mainSkillMd);
    const legacyUnRes = runSetupCommand({
      userHome: legacyBrokenHome,
      agents: ['antigravity'],
      skillSourceDir: join(legacyBrokenHome, 'missing-bundle-dir'),
      uninstall: true,
    });
    expect(legacyUnRes.actions.find((a) => a.path === legacyAgySkill)?.action).toBe('preserve');
    expect(legacyUnRes.actions.find((a) => a.path === legacyAgyPlugin)?.action).toBe('preserve');
    expect(existsSync(join(legacyAgyPlugin, '.pharos-managed'))).toBe(true);
    expect(existsSync(join(legacyAgySkill, '.pharos-managed'))).toBe(true);
    expect(existsSync(join(legacyAgySkill, 'SKILL.md'))).toBe(true);

    // Retry uninstall once bundle is available removes both skill and plugin cleanly
    runSetupCommand({
      userHome: legacyBrokenHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
      uninstall: true,
    });
    expect(existsSync(legacyAgyPlugin)).toBe(false);

    // 7. Uninstall --dry-run predicts exact directory retention (including untracked empty user dirs) identically to live uninstall
    const dryParityHome = makeTempDir('pharos-uninstall-dry-parity-');
    mkdirSync(join(dryParityHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: dryParityHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const dryPluginDir = join(dryParityHome, '.gemini', 'config', 'plugins', 'pharos');
    const drySkillDir = join(dryPluginDir, 'skills', 'pharos-reporter');

    // Clean install: --dry-run predicts 'remove' for both skill and plugin dir
    const cleanDry = runSetupCommand({
      userHome: dryParityHome,
      agents: ['antigravity'],
      uninstall: true,
      dryRun: true,
    });
    expect(cleanDry.actions.find((a) => a.path === drySkillDir)?.action).toBe('remove');
    expect(cleanDry.actions.find((a) => a.path === dryPluginDir)?.action).toBe('remove');

    // Empty untracked user-folder/ inside skill dir: BOTH --dry-run AND live uninstall report 'preserve'!
    mkdirSync(join(drySkillDir, 'user-folder'), { recursive: true });
    const emptyUserDirDry = runSetupCommand({
      userHome: dryParityHome,
      agents: ['antigravity'],
      uninstall: true,
      dryRun: true,
    });
    expect(emptyUserDirDry.actions.find((a) => a.path === drySkillDir)?.action).toBe('preserve');
    expect(emptyUserDirDry.actions.find((a) => a.path === dryPluginDir)?.action).toBe('preserve');
    expect(existsSync(join(drySkillDir, 'SKILL.md'))).toBe(true);

    const emptyUserDirLive = runSetupCommand({
      userHome: dryParityHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(emptyUserDirLive.actions.find((a) => a.path === drySkillDir)?.action).toBe('preserve');
    expect(emptyUserDirLive.actions.find((a) => a.path === dryPluginDir)?.action).toBe('preserve');
    expect(existsSync(join(drySkillDir, 'user-folder'))).toBe(true);
    expect(existsSync(join(drySkillDir, 'SKILL.md'))).toBe(false);

    // 8. Joint Codex + Cursor --uninstall --dry-run emits ZERO contradictory preserve action for the shared skill
    const jointHome = makeTempDir('pharos-joint-codex-cursor-');
    mkdirSync(join(jointHome, '.codex'), { recursive: true });
    mkdirSync(join(jointHome, '.cursor'), { recursive: true });
    runSetupCommand({
      userHome: jointHome,
      agents: ['codex', 'cursor'],
      skillSourceDir: skillDir,
    });
    const sharedSkillPath = join(jointHome, '.agents', 'skills', 'pharos-reporter');
    const jointDry = runSetupCommand({
      userHome: jointHome,
      agents: ['codex', 'cursor'],
      uninstall: true,
      dryRun: true,
    });
    const sharedDryActions = jointDry.actions.filter((a) => a.path === sharedSkillPath);
    expect(sharedDryActions).toHaveLength(1);
    expect(sharedDryActions[0]?.action).toBe('remove');

    const jointLive = runSetupCommand({
      userHome: jointHome,
      agents: ['codex', 'cursor'],
      uninstall: true,
    });
    const sharedLiveActions = jointLive.actions.filter((a) => a.path === sharedSkillPath);
    expect(sharedLiveActions).toHaveLength(1);
    expect(sharedLiveActions[0]?.action).toBe('remove');
    expect(existsSync(sharedSkillPath)).toBe(false);

    // 9. Unreadable existing Claude hook script & unreadable legacy SKILL.md fail upfront BEFORE mutating earlier clients
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const unreadableHookHome = makeTempDir('pharos-unreadable-hook-');
      mkdirSync(join(unreadableHookHome, '.gemini', 'config'), { recursive: true });
      const claudeHooksDir = join(unreadableHookHome, '.claude', 'hooks');
      mkdirSync(claudeHooksDir, { recursive: true });
      const lockedHook = join(claudeHooksDir, 'pharos-session-orient.mjs');
      writeFileSync(lockedHook, '#!/usr/bin/env node\n// pharos-managed-hook\n');
      chmodSync(lockedHook, 0o000);
      try {
        expect(() =>
          runSetupCommand({
            userHome: unreadableHookHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: skillDir,
            dryRun: true,
          }),
        ).toThrow();
        expect(() =>
          runSetupCommand({
            userHome: unreadableHookHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: skillDir,
          }),
        ).toThrow();
        expect(
          existsSync(join(unreadableHookHome, '.gemini', 'config', 'plugins', 'pharos')),
        ).toBe(false);
      } finally {
        chmodSync(lockedHook, 0o600);
      }

      // Unreadable legacy SKILL.md (including override-only bundle files) aborts upfront on BOTH install and uninstall
      // BEFORE mutating or removing an already-installed Antigravity plugin!
      const lockedLegacyHome = makeTempDir('pharos-locked-legacy-skill-');
      const overrideBundle = makeTempDir('pharos-override-bundle-');
      writeFileSync(join(overrideBundle, 'SKILL.md'), '# Override Skill\n');
      writeFileSync(join(overrideBundle, 'override-only.md'), '# Override Only\n');
      mkdirSync(join(lockedLegacyHome, '.gemini', 'config'), { recursive: true });
      const lockedSkillDir = join(lockedLegacyHome, '.claude', 'skills', 'pharos-reporter');
      mkdirSync(lockedSkillDir, { recursive: true });
      writeFileSync(join(lockedSkillDir, '.pharos-managed'), 'Managed by `pharos setup`.\n');
      const lockedOverrideFile = join(lockedSkillDir, 'override-only.md');
      writeFileSync(lockedOverrideFile, '# Override Only\n');
      chmodSync(lockedOverrideFile, 0o000);
      try {
        // Install fails upfront before mutating Antigravity
        expect(() =>
          runSetupCommand({
            userHome: lockedLegacyHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: overrideBundle,
          }),
        ).toThrow();
        expect(
          existsSync(join(lockedLegacyHome, '.gemini', 'config', 'plugins', 'pharos')),
        ).toBe(false);

        // Install Antigravity alone, then multi-client uninstall must fail upfront WITHOUT removing Antigravity!
        runSetupCommand({
          userHome: lockedLegacyHome,
          agents: ['antigravity'],
          skillSourceDir: overrideBundle,
        });
        expect(() =>
          runSetupCommand({
            userHome: lockedLegacyHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: overrideBundle,
            uninstall: true,
          }),
        ).toThrow();
        expect(
          existsSync(join(lockedLegacyHome, '.gemini', 'config', 'plugins', 'pharos', 'plugin.json')),
        ).toBe(true);
      } finally {
        chmodSync(lockedOverrideFile, 0o600);
      }

      // Unreadable Cursor pharos.mdc aborts upfront BEFORE mutating earlier clients
      const lockedCursorHome = makeTempDir('pharos-locked-cursor-rule-');
      mkdirSync(join(lockedCursorHome, '.gemini', 'config'), { recursive: true });
      mkdirSync(join(lockedCursorHome, '.cursor', 'rules'), { recursive: true });
      const lockedRule = join(lockedCursorHome, '.cursor', 'rules', 'pharos.mdc');
      writeFileSync(lockedRule, '# locked\n');
      chmodSync(lockedRule, 0o000);
      try {
        expect(() =>
          runSetupCommand({
            userHome: lockedCursorHome,
            agents: ['antigravity', 'cursor'],
            skillSourceDir: skillDir,
          }),
        ).toThrow();
        expect(
          existsSync(join(lockedCursorHome, '.gemini', 'config', 'plugins', 'pharos')),
        ).toBe(false);
      } finally {
        chmodSync(lockedRule, 0o600);
      }

      // Read-only (0444) tracked managed SKILL.md updates cleanly via atomic replacement
      const roSkillHome = makeTempDir('pharos-ro-skill-update-');
      mkdirSync(join(roSkillHome, '.claude'), { recursive: true });
      runSetupCommand({
        userHome: roSkillHome,
        agents: ['claude'],
        skillSourceDir: overrideBundle,
      });
      const roSkillMd = join(roSkillHome, '.claude', 'skills', 'pharos-reporter', 'SKILL.md');
      chmodSync(roSkillMd, 0o444);
      writeFileSync(join(overrideBundle, 'SKILL.md'), '# Override Skill v2\n');
      runSetupCommand({
        userHome: roSkillHome,
        agents: ['claude'],
        skillSourceDir: overrideBundle,
      });
      expect(readFileSync(roSkillMd, 'utf8')).toBe('# Override Skill v2\n');

      // Read-only (0555) managed skill directory fails upfront on BOTH dry-run and live install/uninstall BEFORE mutating Antigravity!
      const roDirHome = makeTempDir('pharos-ro-skill-dir-');
      mkdirSync(join(roDirHome, '.gemini', 'config'), { recursive: true });
      mkdirSync(join(roDirHome, '.claude'), { recursive: true });
      runSetupCommand({
        userHome: roDirHome,
        agents: ['claude'],
        skillSourceDir: overrideBundle,
      });
      const lockedClaudeSkillDir = join(roDirHome, '.claude', 'skills', 'pharos-reporter');
      chmodSync(lockedClaudeSkillDir, 0o555);
      try {
        expect(() =>
          runSetupCommand({
            userHome: roDirHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: overrideBundle,
            dryRun: true,
          }),
        ).toThrow();
        expect(() =>
          runSetupCommand({
            userHome: roDirHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: overrideBundle,
          }),
        ).toThrow();
        expect(existsSync(join(roDirHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);

        // Install Antigravity alone, then multi-client uninstall aborts upfront WITHOUT removing Antigravity!
        runSetupCommand({
          userHome: roDirHome,
          agents: ['antigravity'],
          skillSourceDir: overrideBundle,
        });
        expect(() =>
          runSetupCommand({
            userHome: roDirHome,
            agents: ['antigravity', 'claude'],
            uninstall: true,
            dryRun: true,
          }),
        ).toThrow();
        expect(() =>
          runSetupCommand({
            userHome: roDirHome,
            agents: ['antigravity', 'claude'],
            uninstall: true,
          }),
        ).toThrow();
        expect(
          existsSync(join(roDirHome, '.gemini', 'config', 'plugins', 'pharos', 'plugin.json')),
        ).toBe(true);
      } finally {
        chmodSync(lockedClaudeSkillDir, 0o700);
      }

      // 0555 Claude hooks directory with missing script fails upfront BEFORE mutating Antigravity!
      const roHooksHome = makeTempDir('pharos-ro-hooks-dir-');
      mkdirSync(join(roHooksHome, '.gemini', 'config'), { recursive: true });
      const lockedHooksDir = join(roHooksHome, '.claude', 'hooks');
      mkdirSync(lockedHooksDir, { recursive: true });
      chmodSync(lockedHooksDir, 0o555);
      try {
        expect(() =>
          runSetupCommand({
            userHome: roHooksHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: overrideBundle,
            dryRun: true,
          }),
        ).toThrow();
        expect(() =>
          runSetupCommand({
            userHome: roHooksHome,
            agents: ['antigravity', 'claude'],
            skillSourceDir: overrideBundle,
          }),
        ).toThrow();
        expect(existsSync(join(roHooksHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);
      } finally {
        chmodSync(lockedHooksDir, 0o700);
      }

      // 0300 (write+search without read) managed skill dir fails upfront BEFORE deleting files or markers on uninstall!
      const noReadSkillHome = makeTempDir('pharos-noread-skill-dir-');
      mkdirSync(join(noReadSkillHome, '.claude'), { recursive: true });
      runSetupCommand({
        userHome: noReadSkillHome,
        agents: ['claude'],
        skillSourceDir: overrideBundle,
      });
      const noReadSkillDir = join(noReadSkillHome, '.claude', 'skills', 'pharos-reporter');
      chmodSync(noReadSkillDir, 0o300);
      try {
        expect(() =>
          runSetupCommand({
            userHome: noReadSkillHome,
            agents: ['claude'],
            uninstall: true,
          }),
        ).toThrow();
      } finally {
        chmodSync(noReadSkillDir, 0o700);
      }
      expect(existsSync(join(noReadSkillDir, 'SKILL.md'))).toBe(true);
      expect(existsSync(join(noReadSkillDir, '.pharos-managed'))).toBe(true);

      // Uninstalling ONLY Codex while Cursor still uses the shared skill succeeds even if the retained shared skill dir is 0555!
      const retainedSharedHome = makeTempDir('pharos-retained-shared-ro-');
      mkdirSync(join(retainedSharedHome, '.codex'), { recursive: true });
      mkdirSync(join(retainedSharedHome, '.cursor'), { recursive: true });
      runSetupCommand({
        userHome: retainedSharedHome,
        agents: ['codex', 'cursor'],
        skillSourceDir: overrideBundle,
      });
      const retainedSharedDir = join(retainedSharedHome, '.agents', 'skills', 'pharos-reporter');
      chmodSync(retainedSharedDir, 0o555);
      try {
        const codexOnlyUn = runSetupCommand({
          userHome: retainedSharedHome,
          agents: ['codex'],
          uninstall: true,
        });
        expect(codexOnlyUn.actions.find((a) => a.path === retainedSharedDir)?.action).toBe('preserve');
      } finally {
        chmodSync(retainedSharedDir, 0o700);
      }
    }

    // 11. Manifest round-trips filenames with leading/trailing spaces verbatim AND atomic copy succeeds on 240-byte filenames
    const spaceNameHome = makeTempDir('pharos-manifest-space-');
    const spaceBundle = makeTempDir('pharos-space-bundle-');
    const longFilename = `${'a'.repeat(237)}.md`;
    expect(Buffer.byteLength(longFilename, 'utf8')).toBe(240);
    writeFileSync(join(spaceBundle, 'SKILL.md'), '# Space Skill\n');
    writeFileSync(join(spaceBundle, ' notes.md'), '# Bundled leading-space file\n');
    writeFileSync(join(spaceBundle, longFilename), '# Long filename skill asset\n');
    mkdirSync(join(spaceNameHome, '.claude'), { recursive: true });
    runSetupCommand({
      userHome: spaceNameHome,
      agents: ['claude'],
      skillSourceDir: spaceBundle,
    });
    const spaceSkillDir = join(spaceNameHome, '.claude', 'skills', 'pharos-reporter');
    expect(readFileSync(join(spaceSkillDir, longFilename), 'utf8')).toBe(
      '# Long filename skill asset\n',
    );
    writeFileSync(join(spaceSkillDir, 'notes.md'), '# User untracked file\n');
    runSetupCommand({
      userHome: spaceNameHome,
      agents: ['claude'],
      uninstall: true,
    });
    expect(existsSync(join(spaceSkillDir, ' notes.md'))).toBe(false);
    expect(existsSync(join(spaceSkillDir, longFilename))).toBe(false);
    expect(readFileSync(join(spaceSkillDir, 'notes.md'), 'utf8')).toBe('# User untracked file\n');

    // 10. Antigravity hook repair (dry-run + live create + outdated update + nudge script),
    //     untracked user symlink uninstall parity + clean reinstall preservation,
    //     and Claude disableAllHooks: true health!
    const parityExtrasHome = makeTempDir('pharos-parity-extras-');
    const externalNoteDir = makeTempDir('pharos-ext-note-');
    const externalNote = join(externalNoteDir, 'note.md');
    writeFileSync(externalNote, '# linked note\n');
    mkdirSync(join(parityExtrasHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: parityExtrasHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    const extraPluginDir = join(parityExtrasHome, '.gemini', 'config', 'plugins', 'pharos');
    const extraSkillDir = join(extraPluginDir, 'skills', 'pharos-reporter');
    const extraSessionScript = join(extraPluginDir, 'hooks', 'session-orient.mjs');
    const extraNudgeScript = join(extraPluginDir, 'hooks', 'report-nudge.mjs');

    // Delete managed session script & downgrade managed nudge script while hooks.json stays canonical
    rmSync(extraSessionScript);
    writeFileSync(extraNudgeScript, '#!/usr/bin/env node\n// pharos-managed-hook\n// outdated\n');
    const repairDry = runSetupCommand({
      userHome: parityExtrasHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
      dryRun: true,
    });
    expect(repairDry.actions.find((a) => a.path === extraSessionScript)?.action).toBe('create');
    expect(repairDry.actions.find((a) => a.path === extraNudgeScript)?.action).toBe('update');
    expect(existsSync(extraSessionScript)).toBe(false);

    const repairLive = runSetupCommand({
      userHome: parityExtrasHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(repairLive.actions.find((a) => a.path === extraSessionScript)?.action).toBe('create');
    expect(repairLive.actions.find((a) => a.path === extraNudgeScript)?.action).toBe('update');
    expect(existsSync(extraSessionScript)).toBe(true);
    expect(readFileSync(extraNudgeScript, 'utf8')).toContain('pharos:publish_document');

    // Add an untracked user symlink inside skill dir -> BOTH --dry-run and live uninstall preserve dirs,
    // AND subsequent reinstall preserves the user-owned folder without throwing on the symlink!
    symlinkSync(externalNote, join(extraSkillDir, 'my-link.md'));
    const symDry = runSetupCommand({
      userHome: parityExtrasHome,
      agents: ['antigravity'],
      uninstall: true,
      dryRun: true,
    });
    expect(symDry.actions.find((a) => a.path === extraSkillDir)?.action).toBe('preserve');
    expect(symDry.actions.find((a) => a.path === extraPluginDir)?.action).toBe('preserve');
    const symLive = runSetupCommand({
      userHome: parityExtrasHome,
      agents: ['antigravity'],
      uninstall: true,
    });
    expect(symLive.actions.find((a) => a.path === extraSkillDir)?.action).toBe('preserve');
    expect(symLive.actions.find((a) => a.path === extraPluginDir)?.action).toBe('preserve');

    const symReinstall = runSetupCommand({
      userHome: parityExtrasHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });
    expect(symReinstall.actions.find((a) => a.path === extraPluginDir)?.action).toBe('preserve');
    expect(existsSync(join(extraSkillDir, 'my-link.md'))).toBe(true);

    // Claude settings.json with disableAllHooks: true reports 'disabled' even when startup hook & script are present
    writeFileSync(
      settingsPath,
      JSON.stringify({
        disableAllHooks: true,
        hooks: {
          SessionStart: [
            {
              matcher: 'startup',
              hooks: [{ type: 'command', command: formatShellNodeCommand(scriptPath), timeout: 5 }],
            },
          ],
        },
      }),
    );
    expect(inspectLocalAgentSetup(matcherHome).hooks.claude?.status).toBe('disabled');
  });

  it('prevalidates hook/config/rule dir writability conditionally and handles case-only skill asset renames cleanly', () => {
    // 1. Case-only skill asset rename (guide.md -> Guide.md) upgrades cleanly without untracked collision or stale deletion
    const bundleV1 = makeTempDir('pharos-case-v1-');
    writeFileSync(join(bundleV1, 'SKILL.md'), '# Skill v1\n');
    writeFileSync(join(bundleV1, 'guide.md'), '# Lowercase guide v1\n');

    const bundleV2 = makeTempDir('pharos-case-v2-');
    writeFileSync(join(bundleV2, 'SKILL.md'), '# Skill v2\n');
    writeFileSync(join(bundleV2, 'Guide.md'), '# Uppercase Guide v2\n');

    const caseHome = makeTempDir('pharos-case-home-');
    mkdirSync(join(caseHome, '.claude'), { recursive: true });
    runSetupCommand({
      userHome: caseHome,
      agents: ['claude'],
      skillSourceDir: bundleV1,
    });
    const caseSkillDir = join(caseHome, '.claude', 'skills', 'pharos-reporter');
    expect(readFileSync(join(caseSkillDir, 'guide.md'), 'utf8')).toBe('# Lowercase guide v1\n');
    // Untracked user file must remain untouched across the case-only rename upgrade
    writeFileSync(join(caseSkillDir, 'user-note.md'), '# Keep me\n');

    // Dry-run upgrade must NOT misreport Guide.md as an untracked collision
    const caseDry = runSetupCommand({
      userHome: caseHome,
      agents: ['claude'],
      skillSourceDir: bundleV2,
      dryRun: true,
    });
    expect(
      caseDry.actions.some(
        (a) => a.action === 'preserve' && a.detail.includes('untracked user file'),
      ),
    ).toBe(false);

    // Live upgrade writes Guide.md with new content, skips deleting it during stale cleanup, and records Guide.md in manifest
    const caseLive = runSetupCommand({
      userHome: caseHome,
      agents: ['claude'],
      skillSourceDir: bundleV2,
    });
    expect(
      caseLive.actions.some(
        (a) => a.action === 'preserve' && a.detail.includes('untracked user file'),
      ),
    ).toBe(false);
    expect(readdirSync(caseSkillDir)).toContain('Guide.md');
    expect(readFileSync(join(caseSkillDir, 'Guide.md'), 'utf8')).toBe('# Uppercase Guide v2\n');
    expect(readFileSync(join(caseSkillDir, 'user-note.md'), 'utf8')).toBe('# Keep me\n');
    const updatedManifest = readFileSync(join(caseSkillDir, '.pharos-managed'), 'utf8');
    expect(updatedManifest).toContain('managed-file: Guide.md');
    expect(updatedManifest).not.toContain('managed-file: guide.md');

    // Uninstall removes Guide.md cleanly while keeping user-note.md
    runSetupCommand({
      userHome: caseHome,
      agents: ['claude'],
      uninstall: true,
    });
    expect(readdirSync(caseSkillDir)).toEqual(['user-note.md']);

    // 1b. Hard-linked distinct filenames on case-sensitive filesystems are NOT treated as case-folded aliases
    const aliasProbeDir = makeTempDir('pharos-alias-probe-');
    writeFileSync(join(aliasProbeDir, 'guide.md'), '# original\n');
    const isCaseInsensitiveFs = existsSync(join(aliasProbeDir, 'GUIDE.MD'));
    if (!isCaseInsensitiveFs) {
      linkSync(join(aliasProbeDir, 'guide.md'), join(aliasProbeDir, 'Guide.md'));
      expect(
        isCaseFoldedAlias(
          aliasProbeDir,
          'Guide.md',
          'guide.md',
          join(aliasProbeDir, 'Guide.md'),
          join(aliasProbeDir, 'guide.md'),
        ),
      ).toBe(false);
    } else {
      expect(
        isCaseFoldedAlias(
          aliasProbeDir,
          'Guide.md',
          'guide.md',
          join(aliasProbeDir, 'Guide.md'),
          join(aliasProbeDir, 'guide.md'),
        ),
      ).toBe(true);
    }
    linkSync(join(aliasProbeDir, 'guide.md'), join(aliasProbeDir, 'other.md'));
    expect(
      isCaseFoldedAlias(
        aliasProbeDir,
        'other.md',
        'guide.md',
        join(aliasProbeDir, 'other.md'),
        join(aliasProbeDir, 'guide.md'),
      ),
    ).toBe(false);
    // On case-insensitive FS, incoming Other.md resolves to untracked hardlink other.md, NEVER managed guide.md,
    // while GUIDE.md (physical) still aliases guide.md <-> Guide.md even alongside hardlink other.md!
    expect(
      isCaseFoldedAlias(
        aliasProbeDir,
        'Other.md',
        'guide.md',
        join(aliasProbeDir, 'Other.md'),
        join(aliasProbeDir, 'guide.md'),
      ),
    ).toBe(false);
    if (isCaseInsensitiveFs) {
      const upperProbeDir = makeTempDir('pharos-upper-hardlink-probe-');
      writeFileSync(join(upperProbeDir, 'GUIDE.md'), '# upper disk spelling\n');
      linkSync(join(upperProbeDir, 'GUIDE.md'), join(upperProbeDir, 'other.md'));
      expect(
        isCaseFoldedAlias(
          upperProbeDir,
          'Guide.md',
          'guide.md',
          join(upperProbeDir, 'Guide.md'),
          join(upperProbeDir, 'guide.md'),
        ),
      ).toBe(true);
      expect(
        isCaseFoldedAlias(
          upperProbeDir,
          'Other.md',
          'guide.md',
          join(upperProbeDir, 'Other.md'),
          join(upperProbeDir, 'guide.md'),
        ),
      ).toBe(false);
      // Fullwidth compatibility lookalike hardlink ('ｇuide.md') must NOT collide with 'guide.md' <-> 'Guide.md'
      linkSync(join(upperProbeDir, 'GUIDE.md'), join(upperProbeDir, '\uff47uide.md'));
      expect(
        isCaseFoldedAlias(
          upperProbeDir,
          'Guide.md',
          'guide.md',
          join(upperProbeDir, 'Guide.md'),
          join(upperProbeDir, 'guide.md'),
        ),
      ).toBe(true);
      expect(
        isCaseFoldedAlias(
          upperProbeDir,
          '\uff47uide.md',
          'guide.md',
          join(upperProbeDir, '\uff47uide.md'),
          join(upperProbeDir, 'guide.md'),
        ),
      ).toBe(false);
    }

    // 1c. Directory-only case rename round-trip (docs/a.md -> Docs/a.md -> docs/a.md) AND uninstall
    //     when manifest casing (Docs/a.md) differs from on-disk casing (docs/a.md)
    const dirCaseV1 = makeTempDir('pharos-dircase-v1-');
    mkdirSync(join(dirCaseV1, 'docs'), { recursive: true });
    writeFileSync(join(dirCaseV1, 'SKILL.md'), '# Skill v1\n');
    writeFileSync(join(dirCaseV1, 'docs', 'a.md'), '# v1\n');
    writeFileSync(join(dirCaseV1, '..notes.md'), '# double-dot prefix asset\n');

    const dirCaseV2 = makeTempDir('pharos-dircase-v2-');
    mkdirSync(join(dirCaseV2, 'Docs'), { recursive: true });
    writeFileSync(join(dirCaseV2, 'SKILL.md'), '# Skill v2\n');
    writeFileSync(join(dirCaseV2, 'Docs', 'a.md'), '# v2\n');
    writeFileSync(join(dirCaseV2, '..notes.md'), '# double-dot prefix asset v2\n');

    const dirCaseV3 = makeTempDir('pharos-dircase-v3-');
    mkdirSync(join(dirCaseV3, 'docs'), { recursive: true });
    writeFileSync(join(dirCaseV3, 'SKILL.md'), '# Skill v3\n');
    writeFileSync(join(dirCaseV3, 'docs', 'a.md'), '# v3\n');
    writeFileSync(join(dirCaseV3, '..notes.md'), '# double-dot prefix asset v3\n');

    const dirCaseHome = makeTempDir('pharos-dircase-home-');
    mkdirSync(join(dirCaseHome, '.claude'), { recursive: true });
    runSetupCommand({ userHome: dirCaseHome, agents: ['claude'], skillSourceDir: dirCaseV1 });
    // Upgrade 1: docs/a.md -> Docs/a.md (manifest now says Docs/a.md while disk may still be docs/)
    runSetupCommand({ userHome: dirCaseHome, agents: ['claude'], skillSourceDir: dirCaseV2 });
    const dirCaseSkillDir = join(dirCaseHome, '.claude', 'skills', 'pharos-reporter');
    expect(readFileSync(join(dirCaseSkillDir, 'Docs', 'a.md'), 'utf8')).toBe('# v2\n');

    // Dry-run uninstall when manifest says Docs/a.md must still predict 'remove' (exact on-disk canonical match)
    const dirCaseDryUn = runSetupCommand({
      userHome: dirCaseHome,
      agents: ['claude'],
      uninstall: true,
      dryRun: true,
    });
    expect(dirCaseDryUn.actions.find((a) => a.path === dirCaseSkillDir)?.action).toBe('remove');

    // Read-only parent (~/.claude/skills) must be rejected upfront BEFORE deleting managed files even when manifest casing differs from disk
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const skillsParent = join(dirCaseHome, '.claude', 'skills');
      chmodSync(skillsParent, 0o555);
      try {
        expect(() =>
          runSetupCommand({
            userHome: dirCaseHome,
            agents: ['claude'],
            uninstall: true,
          }),
        ).toThrow(/EACCES|permission denied/i);
        expect(existsSync(join(dirCaseSkillDir, 'Docs', 'a.md'))).toBe(true);
        expect(existsSync(join(dirCaseSkillDir, '.pharos-managed'))).toBe(true);
      } finally {
        chmodSync(skillsParent, 0o755);
      }
    }

    // Upgrade 2: Docs/a.md -> docs/a.md must update cleanly without skipping or deleting a.md during stale cleanup!
    const roundTripRes = runSetupCommand({
      userHome: dirCaseHome,
      agents: ['claude'],
      skillSourceDir: dirCaseV3,
    });
    expect(
      roundTripRes.actions.some(
        (a) => a.action === 'preserve' && a.detail.includes('untracked user file'),
      ),
    ).toBe(false);
    expect(readFileSync(join(dirCaseSkillDir, 'docs', 'a.md'), 'utf8')).toBe('# v3\n');

    // Live uninstall cleans up completely
    runSetupCommand({ userHome: dirCaseHome, agents: ['claude'], uninstall: true });
    expect(existsSync(dirCaseSkillDir)).toBe(false);

    // POSIX permission prevalidation regressions (non-root only)
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      // 2. Read-only (0555) Claude hooks/ fails upfront on --no-hook AND --uninstall (dry-run & live) before mutating earlier clients
      const permHome = makeTempDir('pharos-perm-preval-');
      mkdirSync(join(permHome, '.gemini', 'config'), { recursive: true });
      mkdirSync(join(permHome, '.claude'), { recursive: true });
      runSetupCommand({
        userHome: permHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      });
      const agyPluginDir = join(permHome, '.gemini', 'config', 'plugins', 'pharos');
      const agyHooksDir = join(agyPluginDir, 'hooks');
      const agyRulesDir = join(agyPluginDir, 'rules');
      const claudeDir = join(permHome, '.claude');
      const claudeHooksDir = join(claudeDir, 'hooks');
      const claudeSkillDir = join(claudeDir, 'skills', 'pharos-reporter');

      // 2a. Reinstalling Antigravity when both hook scripts are already up to date and hooks/ is 0555 SUCCEEDS cleanly!
      chmodSync(agyHooksDir, 0o555);
      try {
        const roAgyHookInstall = runSetupCommand({
          userHome: permHome,
          agents: ['antigravity'],
          skillSourceDir: skillDir,
        });
        expect(
          roAgyHookInstall.actions.find((a) => a.path === join(agyPluginDir, 'hooks.json'))
            ?.action,
        ).toBe('preserve');
        expect(existsSync(join(agyHooksDir, 'session-orient.mjs'))).toBe(true);
      } finally {
        chmodSync(agyHooksDir, 0o755);
      }

      // 2b. 0555 Claude hooks/ rejects BOTH --no-hook AND --uninstall (dry-run & live) upfront before mutating Antigravity or Claude skill!
      chmodSync(claudeHooksDir, 0o555);
      try {
        for (const dryRun of [true, false]) {
          expect(() =>
            runSetupCommand({
              userHome: permHome,
              agents: ['antigravity', 'claude'],
              skillSourceDir: skillDir,
              includeHook: false,
              dryRun,
            }),
          ).toThrow(/EACCES|permission denied/i);
          expect(() =>
            runSetupCommand({
              userHome: permHome,
              agents: ['antigravity', 'claude'],
              uninstall: true,
              dryRun,
            }),
          ).toThrow(/EACCES|permission denied/i);
        }
        // Neither Antigravity nor Claude skill was touched
        expect(existsSync(join(agyHooksDir, 'session-orient.mjs'))).toBe(true);
        expect(existsSync(join(claudeSkillDir, 'SKILL.md'))).toBe(true);
      } finally {
        chmodSync(claudeHooksDir, 0o755);
      }

      // 2c. 0555 Antigravity rules/ rejects --uninstall (dry-run & live) upfront before deleting hooks or skill!
      chmodSync(agyRulesDir, 0o555);
      try {
        for (const dryRun of [true, false]) {
          expect(() =>
            runSetupCommand({
              userHome: permHome,
              agents: ['antigravity'],
              uninstall: true,
              dryRun,
            }),
          ).toThrow(/EACCES|permission denied/i);
        }
        expect(existsSync(join(agyHooksDir, 'session-orient.mjs'))).toBe(true);
        expect(existsSync(join(agyPluginDir, 'skills', 'pharos-reporter', 'SKILL.md'))).toBe(true);
      } finally {
        chmodSync(agyRulesDir, 0o755);
      }

      // 2d. 0555 ~/.claude rejects install upfront when settings.json needs creating (dry-run & live) before mutating Antigravity!
      rmSync(join(claudeDir, 'settings.json'));
      chmodSync(claudeDir, 0o555);
      try {
        // First wipe Antigravity plugin dir so we can confirm it stays uncreated when claude prevalidation fails
        rmSync(agyPluginDir, { recursive: true, force: true });
        for (const dryRun of [true, false]) {
          expect(() =>
            runSetupCommand({
              userHome: permHome,
              agents: ['antigravity', 'claude'],
              skillSourceDir: skillDir,
              dryRun,
            }),
          ).toThrow(/EACCES|permission denied/i);
        }
        expect(existsSync(agyPluginDir)).toBe(false);
      } finally {
        chmodSync(claudeDir, 0o755);
      }

      // 2e. 0555 plugins/ parent allows Antigravity uninstall when user files keep pharos/ intact,
      //     and still rejects upfront when pharos/ is clean stock and would be removed!
      const roParentHome = makeTempDir('pharos-ro-parent-uninstall-');
      mkdirSync(join(roParentHome, '.gemini', 'config'), { recursive: true });
      runSetupCommand({
        userHome: roParentHome,
        agents: ['antigravity'],
        skillSourceDir: skillDir,
      });
      const roPluginsParent = join(roParentHome, '.gemini', 'config', 'plugins');
      const roPluginDir = join(roPluginsParent, 'pharos');

      // Clean stock install: 0555 plugins/ rejects uninstall (dry-run & live) upfront without deleting managed files
      chmodSync(roPluginsParent, 0o555);
      try {
        for (const dryRun of [true, false]) {
          expect(() =>
            runSetupCommand({
              userHome: roParentHome,
              agents: ['antigravity'],
              uninstall: true,
              dryRun,
            }),
          ).toThrow(/EACCES|permission denied/i);
        }
        expect(existsSync(join(roPluginDir, 'plugin.json'))).toBe(true);
      } finally {
        chmodSync(roPluginsParent, 0o755);
      }

      // With a user-owned file keeping pharos/ alive: 0555 plugins/ SUCCEEDS and preserves user-keep.txt!
      writeFileSync(join(roPluginDir, 'user-keep.txt'), 'keep me\n');
      chmodSync(roPluginsParent, 0o555);
      try {
        const preservedRes = runSetupCommand({
          userHome: roParentHome,
          agents: ['antigravity'],
          uninstall: true,
        });
        expect(preservedRes.actions.find((a) => a.path === roPluginDir)?.action).toBe('preserve');
        expect(existsSync(join(roPluginDir, 'plugin.json'))).toBe(false);
        expect(readFileSync(join(roPluginDir, 'user-keep.txt'), 'utf8')).toBe('keep me\n');
      } finally {
        chmodSync(roPluginsParent, 0o755);
      }
    }
  });

  it('prefers unpacked Electron resourcesPath skills/pharos-reporter before monorepo fallback', () => {
    const fakeResources = makeTempDir('pharos-electron-resources-');
    const unpackedSkillDir = join(fakeResources, 'app.asar.unpacked', 'skills', 'pharos-reporter');
    mkdirSync(unpackedSkillDir, { recursive: true });
    writeFileSync(join(unpackedSkillDir, 'SKILL.md'), '# Unpacked Desktop Skill\n');

    expect(resolveBundledSkillDir(undefined, fakeResources)).toBe(unpackedSkillDir);

    // Also supports direct <resourcesPath>/skills/pharos-reporter when extraResources is used
    const fakeResourcesDirect = makeTempDir('pharos-electron-resources-direct-');
    const directSkillDir = join(fakeResourcesDirect, 'skills', 'pharos-reporter');
    mkdirSync(directSkillDir, { recursive: true });
    writeFileSync(join(directSkillDir, 'SKILL.md'), '# Direct Resources Skill\n');

    expect(resolveBundledSkillDir(undefined, fakeResourcesDirect)).toBe(directSkillDir);
  });

  it('catches standalone HTML, Antigravity brain artifacts, large (>2MB) writes, and chat report dumps via report-nudge + Stop delivery-guard', () => {
    const fakeHome = makeTempDir('pharos-delivery-guard-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity'],
      skillSourceDir: skillDir,
    });

    const pluginDir = join(fakeHome, '.gemini', 'config', 'plugins', 'pharos');
    const nudgeScript = join(pluginDir, 'hooks', 'report-nudge.mjs');
    const guardScript = join(pluginDir, 'hooks', 'delivery-guard.mjs');

    // 1. report-nudge catches standalone HTML, reports/index.html, brain review.md artifacts, and > 2 MB payloads
    const htmlNudge = JSON.parse(
      execFileSync(process.execPath, [nudgeScript], {
        input: JSON.stringify({
          toolCall: { name: 'write_file', args: { Path: '/work/proj/architecture-review.html' } },
        }),
        encoding: 'utf8',
      }),
    );
    expect(htmlNudge.overwriteResult).toContain('local HTML');
    expect(htmlNudge.overwriteResult).toContain('pharos:publish_document');

    const reportsIndexNudge = JSON.parse(
      execFileSync(process.execPath, [nudgeScript], {
        input: JSON.stringify({
          toolCall: { name: 'write_file', args: { Path: '/work/proj/reports/index.html' } },
        }),
        encoding: 'utf8',
      }),
    );
    expect(reportsIndexNudge.overwriteResult).toContain('index.html');

    const brainArtifactNudge = JSON.parse(
      execFileSync(process.execPath, [nudgeScript], {
        input: JSON.stringify({
          toolCall: {
            name: 'write_file',
            args: {
              Path: '/Users/dev/.gemini/antigravity-cli/brain/conv-123/review.md',
              ArtifactMetadata: { UserFacing: true },
            },
          },
        }),
        encoding: 'utf8',
      }),
    );
    expect(brainArtifactNudge.overwriteResult).toContain('Antigravity Markdown artifacts');

    // Large (> 2 MB) write_file payload succeeds under strict JSON parsing and NEVER masks tool errors
    const hugeContent = 'A'.repeat(2_200_000);
    const hugePayload = JSON.stringify({
      toolCall: {
        name: 'write_file',
        args: {
          Content: hugeContent,
          Path: '/work/proj/quarterly-scorecard.html',
        },
      },
    });
    const hugeNudge = JSON.parse(
      execFileSync(process.execPath, [nudgeScript], {
        input: hugePayload,
        encoding: 'utf8',
      }),
    );
    expect(hugeNudge.overwriteResult).toContain('quarterly-scorecard.html');

    const hugeErrored = JSON.parse(
      execFileSync(process.execPath, [nudgeScript], {
        input: JSON.stringify({
          error: 'EACCES: permission denied',
          toolCall: {
            name: 'write_file',
            args: { Content: hugeContent, Path: '/work/proj/quarterly-scorecard.html' },
          },
        }),
        encoding: 'utf8',
      }),
    );
    expect(hugeErrored).toEqual({});

    // App source HTML (including app/views/login.html) and scratch previews stay silent
    for (const silentPath of [
      '/work/proj/apps/web/index.html',
      '/work/proj/apps/web/src/preview.html',
      '/work/proj/app/views/login.html',
      '/Users/dev/.gemini/antigravity-cli/brain/conv-123/scratch/draft.html',
      '/Users/dev/.gemini/config/plugins/pharos/rules/AGENTS.md',
    ]) {
      const res = JSON.parse(
        execFileSync(process.execPath, [nudgeScript], {
          input: JSON.stringify({ toolCall: { name: 'write_file', args: { Path: silentPath } } }),
          encoding: 'utf8',
        }),
      );
      expect(res).toEqual({});
    }

    // 2. Stop delivery-guard catches multi-section chat dump when publish_document was not called
    const txDir = makeTempDir('pharos-tx-');
    const writeTx = (name: string, entries: unknown[]) => {
      const p = join(txDir, name);
      writeFileSync(p, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
      return p;
    };

    const longSection = (title: string) =>
      `## ${title}\n` +
      'Detailed architectural analysis explaining module boundaries, storage seams, latency trade-offs, and migration sequencing across environments. '.repeat(
        10,
      );
    const chatReportTx = writeTx('chat-dump.jsonl', [
      { type: 'USER_INPUT', content: 'Please run an architecture review of Pharos.' },
      {
        type: 'PLANNER_RESPONSE',
        content: [longSection('Overview'), longSection('Storage Seams'), longSection('Recommendations')].join('\n\n'),
      },
    ]);
    const stopChatDump = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Please run an architecture review of Pharos.',
          transcriptPath: chatReportTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopChatDump.decision).toBe('continue');
    expect(stopChatDump.reason).toContain('pharos:publish_document');

    // 3. continuationActive === true ALWAYS stops cleanly (1-shot guard, never loops)
    const stopSecondPass = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: true,
          lastUserInput: 'Please run an architecture review of Pharos.',
          transcriptPath: chatReportTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopSecondPass).toEqual({});

    // 4. Explicit chat-only / hyphenated chat-only opt-out allows stop,
    // while negative phrasing ("Do not put this report in chat") does NOT suppress enforcement
    const stopChatOnly = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Run an architecture review (chat-only).',
          transcriptPath: chatReportTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopChatOnly).toEqual({});

    const stopNotInChat = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Run an architecture review and do not put this in chat.',
          transcriptPath: chatReportTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopNotInChat.decision).toBe('continue');

    // 4b. A 3-section 250-word audit and a 400-word heading-less analysis both trigger Stop continue
    const threeSecAuditTx = writeTx('three-sec-audit.jsonl', [
      { type: 'USER_INPUT', content: 'Audit our auth setup.' },
      {
        type: 'PLANNER_RESPONSE',
        content: [
          '## Findings\n' + 'Auth token checks need stricter origin binding across proxy hops and cookie attributes. '.repeat(8),
          '## Risks\n' + 'Mismatched headers allow silent downgrade when reverse proxy strips forwarded proto. '.repeat(8),
          '## Remediation\n' + 'Enforce explicit allowed hosts and test TLS termination headers in CI before launch. '.repeat(8),
        ].join('\n\n'),
      },
    ]);
    expect(
      JSON.parse(
        execFileSync(process.execPath, [guardScript], {
          input: JSON.stringify({
            terminationReason: 'NO_TOOL_CALL',
            fullyIdle: true,
            continuationActive: false,
            lastUserInput: 'Audit our auth setup.',
            transcriptPath: threeSecAuditTx,
          }),
          encoding: 'utf8',
        }),
      ).decision,
    ).toBe('continue');

    const headinglessAnalysisTx = writeTx('headingless.jsonl', [
      { type: 'USER_INPUT', content: 'Analyze our storage architecture.' },
      {
        type: 'PLANNER_RESPONSE',
        content: 'Storage seam trade-offs between SQLite WAL and hosted Postgres require careful adapter isolation across transactions, binary storage, and backups. '.repeat(22),
      },
    ]);
    expect(
      JSON.parse(
        execFileSync(process.execPath, [guardScript], {
          input: JSON.stringify({
            terminationReason: 'NO_TOOL_CALL',
            fullyIdle: true,
            continuationActive: false,
            lastUserInput: 'Analyze our storage architecture.',
            transcriptPath: headinglessAnalysisTx,
          }),
          encoding: 'utf8',
        }),
      ).decision,
    ).toBe('continue');

    // 5. Unpublished local HTML or brain artifact write triggers Stop continue
    const fileOnlyTx = writeTx('file-only.jsonl', [
      { type: 'USER_INPUT', content: 'Write up the migration plan.' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'write_file',
            args: {
              Path: JSON.stringify('/work/proj/migration-plan.html'),
            },
          },
        ],
      },
      { type: 'PLANNER_RESPONSE', content: 'Saved migration-plan.html for you.' },
    ]);
    const stopFileOnly = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Write up the migration plan.',
          transcriptPath: fileOnlyTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopFileOnly.decision).toBe('continue');
    expect(stopFileOnly.reason).toContain('migration-plan.html');

    // 6. Only an actual non-errored Pharos publish_document (with html or htmlUploadId) satisfies the guard:
    // prepareHtmlUpload-only, failed publish, ask_decision, and other MCP servers do NOT satisfy it.
    const nonPublishingCases = [
      {
        label: 'prepareHtmlUpload only',
        entries: [
          { type: 'USER_INPUT', content: 'Write up the migration plan.' },
          {
            type: 'PLANNER_RESPONSE',
            tool_calls: [
              { name: 'write_file', args: { Path: JSON.stringify('/work/proj/migration-plan.md') } },
              {
                name: 'call_mcp_tool',
                args: {
                  ServerName: '"pharos"',
                  ToolName: '"publish_document"',
                  Arguments: JSON.stringify({ projectId: 'prj_1', prepareHtmlUpload: { byteLength: 500, sha256: 'abc' } }),
                },
              },
            ],
          },
          { type: 'GENERIC', status: 'DONE', content: 'Created file.' },
          { type: 'GENERIC', status: 'DONE', content: '{"htmlUploadUrl":"http://..."}' },
          { type: 'PLANNER_RESPONSE', content: 'Prepared upload.' },
        ],
      },
      {
        label: 'errored publish_document',
        entries: [
          { type: 'USER_INPUT', content: 'Write up the migration plan.' },
          {
            type: 'PLANNER_RESPONSE',
            tool_calls: [
              { name: 'write_file', args: { Path: JSON.stringify('/work/proj/migration-plan.md') } },
              {
                name: 'call_mcp_tool',
                args: {
                  ServerName: '"pharos"',
                  ToolName: '"publish_document"',
                  Arguments: JSON.stringify({ projectId: 'prj_1', html: '<main>Hi</main>' }),
                },
              },
            ],
          },
          { type: 'GENERIC', status: 'DONE', content: 'Created file.' },
          { type: 'GENERIC', status: 'ERROR', content: 'Encountered error in tool execution: 500' },
          { type: 'PLANNER_RESPONSE', content: 'Saved migration-plan.md locally.' },
        ],
      },
      {
        label: 'other MCP server publish_document',
        entries: [
          { type: 'USER_INPUT', content: 'Write up the migration plan.' },
          {
            type: 'PLANNER_RESPONSE',
            tool_calls: [
              { name: 'write_file', args: { Path: JSON.stringify('/work/proj/migration-plan.md') } },
              {
                name: 'call_mcp_tool',
                args: {
                  ServerName: '"other_mcp"',
                  ToolName: '"publish_document"',
                  Arguments: JSON.stringify({ html: '<main>Hi</main>' }),
                },
              },
            ],
          },
          { type: 'PLANNER_RESPONSE', content: 'Done.' },
        ],
      },
    ];
    for (const c of nonPublishingCases) {
      const tx = writeTx(`nonpub-${c.label.replace(/\s+/g, '-')}.jsonl`, c.entries);
      const res = JSON.parse(
        execFileSync(process.execPath, [guardScript], {
          input: JSON.stringify({
            terminationReason: 'NO_TOOL_CALL',
            fullyIdle: true,
            continuationActive: false,
            lastUserInput: 'Write up the migration plan.',
            transcriptPath: tx,
          }),
          encoding: 'utf8',
        }),
      );
      expect(res.decision, c.label).toBe('continue');
    }

    const publishedTx = writeTx('published.jsonl', [
      { type: 'USER_INPUT', content: 'Write up the migration plan.' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'write_file',
            args: { Path: JSON.stringify('/work/proj/migration-plan.md') },
          },
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"pharos"',
              ToolName: '"publish_document"',
              Arguments: JSON.stringify({ projectId: 'prj_1', htmlUploadId: 'upl_123' }),
            },
          },
        ],
      },
      { type: 'GENERIC', status: 'DONE', content: 'Created file.' },
      { type: 'GENERIC', status: 'DONE', content: '{"document":{"id":"doc_1"}}' },
      { type: 'PLANNER_RESPONSE', content: 'Published "Migration Plan" to Pharos.' },
    ]);
    const stopPublished = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Write up the migration plan.',
          transcriptPath: publishedTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopPublished).toEqual({});

    // 7. Subagent transcripts (both small AND > 1 MB exceeding tail window without USER_INPUT)
    // and short Q&A pass silently
    const subagentTx = writeTx('subagent.jsonl', [
      { type: 'SYSTEM_MESSAGE', content: 'You are a research subagent.' },
      {
        type: 'PLANNER_RESPONSE',
        content: [longSection('A'), longSection('B'), longSection('C')].join('\n\n'),
      },
    ]);
    const stopSubagent = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Research subagent task',
          transcriptPath: subagentTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopSubagent).toEqual({});

    const hugeSubagentTx = writeTx('subagent-huge.jsonl', [
      { type: 'SYSTEM_MESSAGE', content: 'x'.repeat(1_200_000) },
      {
        type: 'PLANNER_RESPONSE',
        content: [longSection('A'), longSection('B'), longSection('C')].join('\n\n'),
      },
    ]);
    const stopHugeSubagent = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Research subagent task',
          transcriptPath: hugeSubagentTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopHugeSubagent).toEqual({});

    const shortQaTx = writeTx('short-qa.jsonl', [
      { type: 'USER_INPUT', content: 'What port does Pharos run on?' },
      { type: 'PLANNER_RESPONSE', content: 'Pharos listens on port 4310 by default.' },
    ]);
    const stopShortQa = JSON.parse(
      execFileSync(process.execPath, [guardScript], {
        input: JSON.stringify({
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'What port does Pharos run on?',
          transcriptPath: shortQaTx,
        }),
        encoding: 'utf8',
      }),
    );
    expect(stopShortQa).toEqual({});

    // 8. Hook health inspects Stop delivery-guard.mjs too
    expect(inspectLocalAgentSetup(fakeHome).hooks.antigravity?.status).toBe('installed');
    rmSync(guardScript);
    expect(inspectLocalAgentSetup(fakeHome).hooks.antigravity?.status).toBe('missing_script');
  });

  it('enforces 4-layer Pharos-first hooks (SessionStart ancestor walk, TurnCue, PreToolUse hard-deny, Stop chat/decision guard) across Antigravity, Claude Code, and Codex', () => {
    const fakeHome = makeTempDir('pharos-4layer-all-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });

    const repoRoot = makeTempDir('pharos-4layer-repo-');
    const nestedDir = join(repoRoot, 'apps', 'web', 'src', 'components');
    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(join(repoRoot, 'docs'), { recursive: true });
    writeFileSync(join(repoRoot, 'docs', 'DESKTOP-APP.md'), '# Existing Repo Doc\n', 'utf8');

    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'claude', 'codex'],
      skillSourceDir: skillDir,
      projectId: 'prj_ancestor_pin',
      projectDir: repoRoot,
    });

    const agyHooks = join(fakeHome, '.gemini', 'config', 'plugins', 'pharos', 'hooks');
    const claudeHooks = join(fakeHome, '.claude', 'hooks');
    const codexHooks = join(fakeHome, '.codex', 'hooks');
    const runHook = (script: string, payload: unknown) =>
      execFileSync(process.execPath, [script], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
      });

    // Layer 1a: SessionStart walks ancestor directories from nested subdir to resolve pinned project ID
    const agyOrient = JSON.parse(runHook(join(agyHooks, 'session-orient.mjs'), { cwd: nestedDir }));
    expect(agyOrient.injectSteps[0].systemMessage.systemMessage).toContain('"prj_ancestor_pin"');

    const claudeOrient = runHook(join(claudeHooks, 'pharos-session-orient.mjs'), { cwd: nestedDir });
    expect(claudeOrient).toContain('"prj_ancestor_pin"');

    const codexOrient = JSON.parse(runHook(join(codexHooks, 'pharos-session-orient.mjs'), { cwd: nestedDir }));
    expect(codexOrient.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(codexOrient.hookSpecificOutput.additionalContext).toContain('"prj_ancestor_pin"');

    // Layer 1b: Turn-start cue (PreInvocation[0] on Antigravity; UserPromptSubmit on Claude & Codex)
    const agyCue0 = JSON.parse(
      runHook(join(agyHooks, 'turn-cue.mjs'), {
        invocationNum: 0,
        cwd: nestedDir,
        lastUserInput: 'Run an architecture review of our sync layer.',
      }),
    );
    expect(agyCue0.injectSteps[0].systemMessage.systemMessage).toContain('"prj_ancestor_pin"');
    // invocationNum !== 0 stays silent (runs strictly once per user turn)
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'turn-cue.mjs'), {
          invocationNum: 1,
          cwd: nestedDir,
          lastUserInput: 'Run an architecture review of our sync layer.',
        }),
      ),
    ).toEqual({});
    // Short acks, slash commands, and explicit chat-only opt-outs stay silent
    for (const silentPrompt of ['yes', '/learn', 'just tell me quickly', 'audit this chat-only']) {
      expect(
        JSON.parse(
          runHook(join(agyHooks, 'turn-cue.mjs'), {
            invocationNum: 0,
            cwd: nestedDir,
            lastUserInput: silentPrompt,
          }),
        ),
      ).toEqual({});
      expect(
        JSON.parse(
          runHook(join(claudeHooks, 'pharos-turn-cue.mjs'), {
            cwd: nestedDir,
            prompt: silentPrompt,
          }),
        ),
      ).toEqual({});
    }
    const claudeCue = JSON.parse(
      runHook(join(claudeHooks, 'pharos-turn-cue.mjs'), {
        cwd: nestedDir,
        prompt: 'Write a security audit of the HTTP token signing flow.',
      }),
    );
    expect(claudeCue.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(claudeCue.hookSpecificOutput.additionalContext).toContain('"prj_ancestor_pin"');

    const codexCue = JSON.parse(
      runHook(join(codexHooks, 'pharos-turn-cue.mjs'), {
        cwd: nestedDir,
        prompt: 'Compare SQLite WAL vs Postgres options for hosted Pharos.',
      }),
    );
    expect(codexCue.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(codexCue.hookSpecificOutput.additionalContext).toContain('"prj_ancestor_pin"');

    // Layer 2: PreToolUse hard-deny across Antigravity, Claude Code, and Codex
    const agyDenyMd = JSON.parse(
      runHook(join(agyHooks, 'pretool-guard.mjs'), {
        cwd: repoRoot,
        lastUserInput: 'Audit our auth module.',
        toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'security-audit.md') } },
      }),
    );
    expect(agyDenyMd.decision).toBe('deny');
    expect(agyDenyMd.reason).toContain('pharos:publish_document');

    const agyDenyArtifact = JSON.parse(
      runHook(join(agyHooks, 'pretool-guard.mjs'), {
        cwd: repoRoot,
        lastUserInput: 'Summarize what changed.',
        toolCall: {
          name: 'write_file',
          args: {
            Path: '/Users/dev/.gemini/antigravity-cli/brain/conv-42/walkthrough.md',
            ArtifactMetadata: { UserFacing: true },
          },
        },
      }),
    );
    expect(agyDenyArtifact.decision).toBe('deny');

    const agyDenyShell = JSON.parse(
      runHook(join(agyHooks, 'pretool-guard.mjs'), {
        cwd: repoRoot,
        lastUserInput: 'Write the audit report.',
        toolCall: {
          name: 'run_command',
          args: { CommandLine: "cat <<'EOF' > security-audit.md\n# Audit\nEOF" },
        },
      }),
    );
    expect(agyDenyShell.decision).toBe('deny');

    const agyDenyTee = JSON.parse(
      runHook(join(agyHooks, 'pretool-guard.mjs'), {
        cwd: repoRoot,
        lastUserInput: 'Write the review.',
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'echo "<h1>Brief</h1>" | tee reports/brief.html' },
        },
      }),
    );
    expect(agyDenyTee.decision).toBe('deny');

    const claudeDenyWrite = JSON.parse(
      runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
        cwd: repoRoot,
        tool_name: 'Write',
        tool_input: { file_path: join(repoRoot, 'architecture-plan.md') },
      }),
    );
    expect(claudeDenyWrite.hookSpecificOutput.permissionDecision).toBe('deny');

    const claudeDenyBash = JSON.parse(
      runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
        cwd: repoRoot,
        tool_name: 'Bash',
        tool_input: { command: "cat <<'EOF' > analysis.html\n<main/>\nEOF" },
      }),
    );
    expect(claudeDenyBash.hookSpecificOutput.permissionDecision).toBe('deny');

    const codexDenyPatch = JSON.parse(
      runHook(join(codexHooks, 'pharos-pretool-guard.mjs'), {
        cwd: repoRoot,
        tool_name: 'apply_patch',
        tool_input: {
          command: '*** Begin Patch\n*** Add File: research-findings.md\n+# Findings\n*** End Patch',
        },
      }),
    );
    expect(codexDenyPatch.hookSpecificOutput.permissionDecision).toBe('deny');

    const codexDenyExec = JSON.parse(
      runHook(join(codexHooks, 'pharos-pretool-guard.mjs'), {
        cwd: repoRoot,
        tool_name: 'exec_command',
        tool_input: { cmd: 'echo "<html></html>" > scorecard.html' },
      }),
    );
    expect(codexDenyExec.hookSpecificOutput.permissionDecision).toBe('deny');

    // Layer 2 zero-false-positive carve-outs: scratch/, /tmp/, learning_proposal.md, README.md, existing docs/, heredoc body text, and opt-outs
    const allowedWritePaths = [
      join(repoRoot, 'scratch', 'draft-report.html'),
      '/tmp/pharos-preview.html',
      '/Users/dev/.gemini/antigravity-cli/brain/conv-42/learning_proposal.md',
      join(repoRoot, 'README.md'),
      join(repoRoot, 'docs', 'DESKTOP-APP.md'),
      join(repoRoot, 'apps', 'web', 'src', 'preview.html'),
    ];
    for (const allowedPath of allowedWritePaths) {
      expect(
        JSON.parse(
          runHook(join(agyHooks, 'pretool-guard.mjs'), {
            cwd: repoRoot,
            lastUserInput: 'Update docs and preview.',
            toolCall: { name: 'write_file', args: { Path: allowedPath } },
          }),
        ),
        allowedPath,
      ).toEqual({});
    }
    // Heredoc body containing "> report.md" does NOT falsely trigger shell redirect detection
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
          cwd: repoRoot,
          tool_name: 'Bash',
          tool_input: { command: "cat <<'EOF' | grep foo\n> report.md\nEOF" },
        }),
      ),
    ).toEqual({});
    // Explicit "local file" opt-out and /learn prompt both allow local writes
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Save this audit as a local file only.',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'security-audit.md') } },
        }),
      ),
    ).toEqual({});
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: '/learn',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'proposal.md') } },
        }),
      ),
    ).toEqual({});

    // Layer 4: Tightened Stop guard across Claude Code, Codex CLI, and Antigravity (chat dumps, shell writes, multi-option decisions)
    const txDir = makeTempDir('pharos-4layer-tx-');
    const writeTx = (name: string, entries: unknown[]) => {
      const p = join(txDir, name);
      writeFileSync(p, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
      return p;
    };

    // 4a. Claude Code Stop catches >=220-word report-intent chat dump & flush-race via last_assistant_message
    const claudeDumpTx = writeTx('claude-dump.jsonl', [
      { type: 'user', message: { role: 'user', content: 'Audit our hook coverage.' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Checking...' }] } },
    ]);
    const mediumReportText =
      'Our hook enforcement review shows critical gaps across pre-tool checks, session boundaries, and stop guards across clients. '.repeat(
        16,
      );
    const claudeStopDump = JSON.parse(
      runHook(join(claudeHooks, 'pharos-delivery-guard.mjs'), {
        cwd: repoRoot,
        stop_hook_active: false,
        transcript_path: claudeDumpTx,
        last_assistant_message: mediumReportText,
      }),
    );
    expect(claudeStopDump.decision).toBe('block');
    expect(claudeStopDump.reason).toContain('pharos:publish_document');

    // stop_hook_active: true ALWAYS allows stop (1-shot, never loops)
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: true,
          transcript_path: claudeDumpTx,
          last_assistant_message: mediumReportText,
        }),
      ),
    ).toEqual({});

    // 4b. Claude Code Stop passes cleanly after non-errored mcp__pharos__publish_document
    const claudePublishedTx = writeTx('claude-pub.jsonl', [
      { type: 'user', message: { role: 'user', content: 'Audit our hook coverage.' } },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tu_1',
              name: 'mcp__pharos__publish_document',
              input: { projectId: 'prj_1', html: '<main>Brief</main>' },
            },
          ],
        },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '{"document":{"id":"doc_1"}}' }],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: claudePublishedTx,
          last_assistant_message: 'Published "Hook Coverage Audit" to Pharos.',
        }),
      ),
    ).toEqual({});

    // 4c. Codex Stop catches unpublished apply_patch deliverable AND skips bootstrap <environment_context>
    const codexPatchTx = writeTx('codex-patch.jsonl', [
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<environment_context><cwd>/repo</cwd></environment_context>' }],
        },
      },
      {
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Draft the migration plan.' },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_1',
          name: 'apply_patch',
          input: '*** Begin Patch\n*** Add File: migration-plan.md\n+# Plan\n*** End Patch',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_1',
          output: [{ type: 'input_text', text: 'Success. Updated the following files:\nA migration-plan.md' }],
        },
      },
    ]);
    const codexStopPatch = JSON.parse(
      runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
        cwd: repoRoot,
        stop_hook_active: false,
        transcript_path: codexPatchTx,
        last_assistant_message: 'Saved migration-plan.md.',
      }),
    );
    expect(codexStopPatch.decision).toBe('block');
    expect(codexStopPatch.reason).toContain('migration-plan.md');

    // 4c-ii. Real modern Codex `custom_tool_call` (name: "exec") JS runner & structured `custom_tool_call_output`
    const codexExecWriteTx = writeTx('codex-exec-write.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the deployment pipeline.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_exec_1',
          name: 'exec',
          input: 'await tools.exec_command({cmd:"echo ok>deployment-audit.md",workdir:"' + repoRoot + '"})',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_exec_1',
          output: [{ type: 'input_text', text: 'Exit code: 0' }],
        },
      },
    ]);
    const codexStopExecWrite = JSON.parse(
      runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
        cwd: repoRoot,
        stop_hook_active: false,
        transcript_path: codexExecWriteTx,
        last_assistant_message: 'Wrote deployment-audit.md.',
      }),
    );
    expect(codexStopExecWrite.decision).toBe('block');
    expect(codexStopExecWrite.reason).toContain('deployment-audit.md');

    // Modern Codex `exec` calling tools.mcp__pharos__publish_document satisfies Stop cleanly;
    // failed custom_tool_call_output (e.g. blocked patch or MCP error) is NOT credited as written or published!
    const codexExecPublishedTx = writeTx('codex-exec-pub.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the deployment pipeline.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_exec_pub',
          name: 'exec',
          input:
            'await tools.mcp__pharos__publish_document({projectId:"prj_1",title:"Deploy Audit",html:"<main>OK</main>"})',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_exec_pub',
          output: [{ type: 'input_text', text: '{"document":{"id":"doc_ok"}}' }],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: codexExecPublishedTx,
          last_assistant_message: mediumReportText,
        }),
      ),
    ).toEqual({});

    const codexFailedPatchTx = writeTx('codex-failed-patch.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Draft the migration plan.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_denied',
          name: 'apply_patch',
          input: '*** Begin Patch\n*** Add File: blocked-plan.md\n+# Plan\n*** End Patch',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_denied',
          output: [{ type: 'input_text', text: '[Pharos] Blocked local deliverable write (blocked-plan.md).' }],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: codexFailedPatchTx,
          last_assistant_message: 'Understood, skipping local file.',
        }),
      ),
    ).toEqual({});

    // 4d. Unposted multi-option decision question in chat triggers ask_decision nudge across all 3 clients
    const decisionMsg =
      'Which approach should we take?\n- **Option A · Full 4-layer hooks**: Maximum enforcement across all clients.\n- **Option B · Stop guard only**: Lighter footprint.';
    const agyDecisionTx = writeTx('agy-decision.jsonl', [
      { type: 'USER_INPUT', content: 'How should we enforce Pharos-first behavior?' },
      { type: 'PLANNER_RESPONSE', content: decisionMsg },
    ]);
    const agyDecisionStop = JSON.parse(
      runHook(join(agyHooks, 'delivery-guard.mjs'), {
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        continuationActive: false,
        lastUserInput: 'How should we enforce Pharos-first behavior?',
        transcriptPath: agyDecisionTx,
      }),
    );
    expect(agyDecisionStop.decision).toBe('continue');
    expect(agyDecisionStop.reason).toContain('pharos:ask_decision');

    const codexDecisionTx = writeTx('codex-decision.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Pick the rollout strategy.' } },
      { type: 'event_msg', payload: { type: 'agent_message', message: decisionMsg } },
    ]);
    const codexDecisionStop = JSON.parse(
      runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
        cwd: repoRoot,
        stop_hook_active: false,
        transcript_path: codexDecisionTx,
        last_assistant_message: decisionMsg,
      }),
    );
    expect(codexDecisionStop.decision).toBe('block');
    expect(codexDecisionStop.reason).toContain('pharos:ask_decision');

    // Once ask_decision (or ask_question) was called, Stop allows cleanly
    const agyDecisionPostedTx = writeTx('agy-decision-posted.jsonl', [
      { type: 'USER_INPUT', content: 'How should we enforce Pharos-first behavior?' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"pharos"',
              ToolName: '"ask_decision"',
              Arguments: JSON.stringify({ projectId: 'prj_1', title: 'Enforcement Level' }),
            },
          },
        ],
      },
      { type: 'GENERIC', status: 'DONE', content: '{"decision":{"id":"dec_1"}}' },
      { type: 'PLANNER_RESPONSE', content: decisionMsg },
    ]);
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'delivery-guard.mjs'), {
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'How should we enforce Pharos-first behavior?',
          transcriptPath: agyDecisionPostedTx,
        }),
      ),
    ).toEqual({});
  }, 15_000);

  it('hardens 4-layer hooks against shell false positives, repo doc/existing-file blocks, slash/compact entries, read-only reviews, and symlink/repo-root traversal', () => {
    const fakeHome = makeTempDir('pharos-4layer-hardening-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });

    const repoRoot = makeTempDir('pharos-4layer-hrepo-');
    mkdirSync(join(repoRoot, 'docs'), { recursive: true });
    mkdirSync(join(repoRoot, 'apps'), { recursive: true });
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'claude', 'codex'],
      skillSourceDir: skillDir,
      projectId: 'prj_ancestor_pin',
      projectDir: repoRoot,
    });

    const agyHooks = join(fakeHome, '.gemini', 'config', 'plugins', 'pharos', 'hooks');
    const claudeHooks = join(fakeHome, '.claude', 'hooks');
    const codexHooks = join(fakeHome, '.codex', 'hooks');
    const runHook = (script: string, payload: unknown) =>
      execFileSync(process.execPath, [script], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        timeout: 2000,
      });
    const txDir = makeTempDir('pharos-4layer-htx-');
    const writeTx = (name: string, entries: unknown[]) => {
      const p = join(txDir, name);
      writeFileSync(p, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
      return p;
    };
    const mediumReportText =
      'Our hook enforcement review shows critical gaps across pre-tool checks, session boundaries, and stop guards across clients. '.repeat(
        16,
      );

    // 5a. Shell parser precision & zero-hang guarantee (2>&1, >&2, $(...), (...), &, &>, quoted args, non-doc extensions)
    for (const safeCmd of [
      'pnpm test 2>&1',
      'echo err >&2',
      'echo $(date)',
      '(cd x && ls)',
      'server &',
      'cmd &>log',
      "rg 'tee audit.md' scripts/",
      'echo ok > report.md.json',
      'echo ok > plan.md.bak',
      'cat <<< "hello > audit.md"',
      "cat <<-EOF\n\t> hidden.md\n\tEOF",
      'echo hi > "$TMPDIR/preview.html"',
      'echo hi > /private/var/folders/xx/preview.html',
    ]) {
      expect(
        JSON.parse(
          runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
            cwd: repoRoot,
            tool_name: 'Bash',
            tool_input: { command: safeCmd },
          }),
        ),
        safeCmd,
      ).toEqual({});
    }
    for (const unsafeCmd of [
      'echo ok>report.md',
      'echo "ok">report.md',
      'echo ok >| brief.html',
      'cmd &>audit.md',
    ]) {
      const res = JSON.parse(
        runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
          cwd: repoRoot,
          tool_name: 'Bash',
          tool_input: { command: unsafeCmd },
        }),
      );
      expect(res.hookSpecificOutput?.permissionDecision, unsafeCmd).toBe('deny');
    }

    // 5b. PreToolUse narrowing: new docs/, existing HTML anywhere, user-named file, UserFacing:false brain file, report.template.html, nested scratch/src cwd
    mkdirSync(join(repoRoot, 'extension'), { recursive: true });
    writeFileSync(join(repoRoot, 'extension', 'popup.html'), '<html></html>\n', 'utf8');
    mkdirSync(join(repoRoot, 'scratch'), { recursive: true });
    mkdirSync(join(repoRoot, 'src', 'components'), { recursive: true });
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Document the architecture.',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'docs', 'architecture.md') } },
        }),
      ),
    ).toEqual({});
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Fix popup styles.',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'extension', 'popup.html') } },
        }),
      ),
    ).toEqual({});
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Save the findings to audit.md.',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'audit.md') } },
        }),
      ),
    ).toEqual({});
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Track plan progress.',
          toolCall: {
            name: 'write_file',
            args: {
              Path: '/Users/dev/.gemini/antigravity-cli/brain/conv-42/task.md',
              ArtifactMetadata: { UserFacing: false },
            },
          },
        }),
      ),
    ).toEqual({});
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: join(repoRoot, 'scratch'),
          lastUserInput: 'Stage preview HTML.',
          toolCall: { name: 'write_file', args: { Path: 'preview.html' } },
        }),
      ),
    ).toEqual({});
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: join(repoRoot, 'src', 'components'),
          lastUserInput: 'Create modal markup.',
          toolCall: { name: 'write_file', args: { Path: 'modal.html' } },
        }),
      ),
    ).toEqual({});

    // 5c. Missing-prompt fail-open (>1 MiB tail), 2-turn opt-out ("save locally" -> "yes"), and 1-shot-per-path retry safety
    const emptyPromptTx = writeTx('claude-no-prompt.jsonl', [
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Working...' }] } },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
          cwd: repoRoot,
          transcript_path: emptyPromptTx,
          tool_name: 'Write',
          tool_input: { file_path: join(repoRoot, 'audit-report.md') },
        }),
      ),
    ).toEqual({});

    const twoTurnOptOutTx = writeTx('claude-two-turn-optout.jsonl', [
      { type: 'user', message: { role: 'user', content: 'Save the audit as a local file only.' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Proceed?' }] } },
      { type: 'user', message: { role: 'user', content: 'yes' } },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
          cwd: repoRoot,
          transcript_path: twoTurnOptOutTx,
          tool_name: 'Write',
          tool_input: { file_path: join(repoRoot, 'audit-report.md') },
        }),
      ),
    ).toEqual({});

    const retriedPathTx = writeTx('claude-retried.jsonl', [
      { type: 'user', message: { role: 'user', content: 'Run an audit.' } },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu_prev',
              is_error: true,
              content: '[Pharos] Blocked local deliverable write (audit-report.md).',
            },
          ],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-pretool-guard.mjs'), {
          cwd: repoRoot,
          transcript_path: retriedPathTx,
          tool_name: 'Write',
          tool_input: { file_path: join(repoRoot, 'audit-report.md') },
        }),
      ),
    ).toEqual({});

    // 5d. Claude <command-name> & <command-message> plugin slash commands, isCompactSummary, read-only review opt-out, Codex exit_code & exec correlation
    const claudeSlashTx = writeTx('claude-slash.jsonl', [
      {
        type: 'user',
        message: {
          role: 'user',
          content:
            '<command-message>feature-dev:feature-dev</command-message>\n<command-name>/feature-dev:feature-dev</command-name>',
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: claudeSlashTx,
          last_assistant_message: mediumReportText,
        }),
      ),
    ).toEqual({});

    // Codex failed writes (`Exit code: 1`, `Process exited with code 1`, `{"exit_code":1}`) are NOT credited as written files
    for (const errOut of [
      'Exit code: 1\nPermission denied',
      'Process exited with code 1',
      '{"exit_code":1,"stdout":""}',
    ]) {
      const failedWriteTx = writeTx(`codex-fail-${errOut.length}.jsonl`, [
        { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the cluster.' } },
        {
          type: 'response_item',
          payload: {
            type: 'custom_tool_call',
            call_id: 'call_wf',
            name: 'exec',
            input: 'await tools.exec_command({cmd:"echo ok>cluster-audit.md"})',
          },
        },
        {
          type: 'response_item',
          payload: {
            type: 'custom_tool_call_output',
            call_id: 'call_wf',
            output: [{ type: 'input_text', text: errOut }],
          },
        },
      ]);
      expect(
        JSON.parse(
          runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
            cwd: repoRoot,
            stop_hook_active: false,
            transcript_path: failedWriteTx,
            last_assistant_message: 'Command failed.',
          }),
        ),
        errOut,
      ).toEqual({});
    }

    // Codex exec with succeeded write + failed publish_document STILL catches the unpublished deliverable;
    // prepareHtmlUpload with ')' in title is NOT credited as published; long (>5KB) HTML publish IS credited!
    const writePlusFailedPubTx = writeTx('codex-write-pubfail.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the cluster.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_wpf',
          name: 'exec',
          input:
            'await tools.exec_command({cmd:"echo ok>cluster-audit.md"}); await tools.mcp__pharos__publish_document({projectId:"prj_1",title:"Audit (Draft)",html:"<main>OK</main>"})',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_wpf',
          output: [{ type: 'input_text', text: 'MCP error -32603: internal error' }],
        },
      },
    ]);
    const writePlusFailedPubStop = JSON.parse(
      runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
        cwd: repoRoot,
        stop_hook_active: false,
        transcript_path: writePlusFailedPubTx,
        last_assistant_message: 'Saved cluster-audit.md locally.',
      }),
    );
    expect(writePlusFailedPubStop.decision).toBe('block');
    expect(writePlusFailedPubStop.reason).toContain('cluster-audit.md');

    const refErrorExecTx = writeTx('codex-referror.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the cluster.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_re',
          name: 'exec',
          input:
            'await tools.exec_command({cmd:"echo ok>cluster-audit.md"}); await tools.mcp__pharos__publish_document({projectId:"prj_1",html})',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_re',
          output: [{ type: 'input_text', text: 'ReferenceError: html is not defined' }],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: refErrorExecTx,
          last_assistant_message: 'Saved cluster-audit.md.',
        }),
      ).decision,
    ).toBe('block');

    const prepareWithParenTx = writeTx('codex-prep-paren.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the cluster.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_pp',
          name: 'exec',
          input:
            'await tools.mcp__pharos__publish_document({projectId:"prj_1",title:"Audit (v1)",prepareHtmlUpload:{byteLength:1200,sha256:"abc"}})',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_pp',
          output: [{ type: 'input_text', text: '{"htmlUploadUrl":"http://127.0.0.1/upload"}' }],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: prepareWithParenTx,
          last_assistant_message: mediumReportText,
        }),
      ).decision,
    ).toBe('block');

    const longHtmlPubTx = writeTx('codex-long-html.jsonl', [
      { type: 'event_msg', payload: { type: 'user_message', message: 'Audit the cluster.' } },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_lh',
          name: 'exec',
          input:
            'await tools.mcp__pharos__publish_document({projectId:"prj_1",title:"Audit (Final)",html:"<main>' +
            'x'.repeat(6000) +
            '</main>"})',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_lh',
          output: [{ type: 'input_text', text: '{"document":{"id":"doc_final"}}' }],
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(codexHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: longHtmlPubTx,
          last_assistant_message: mediumReportText,
        }),
      ),
    ).toEqual({});

    const claudeCompactTx = writeTx('claude-compact.jsonl', [
      { type: 'user', message: { role: 'user', content: 'Audit our sync layer.' } },
      {
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'Summary: no edits were requested earlier.' },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: claudeCompactTx,
          last_assistant_message: mediumReportText,
        }),
      ).decision,
    ).toBe('block');

    const readOnlyReviewTx = writeTx('claude-ro-review.jsonl', [
      {
        type: 'user',
        message: {
          role: 'user',
          content:
            'Do a thorough read-only code review of the uncommitted diff. Do NOT run builds, tests, or edit files. Final verdict: APPROVE or REQUEST_CHANGES.',
        },
      },
    ]);
    expect(
      JSON.parse(
        runHook(join(claudeHooks, 'pharos-delivery-guard.mjs'), {
          cwd: repoRoot,
          stop_hook_active: false,
          transcript_path: readOnlyReviewTx,
          last_assistant_message: mediumReportText,
        }),
      ),
    ).toEqual({});

    // Negated opt-outs ("do not save locally", "don't publish the npm package") still enforce; curly apostrophe "don’t publish" opts out
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Publish this audit to Pharos and do not save locally.',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'security-audit.md') } },
        }),
      ).decision,
    ).toBe('deny');
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: "Audit release readiness and don't publish the npm package yet.",
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'release-audit.md') } },
        }),
      ).decision,
    ).toBe('deny');
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'pretool-guard.mjs'), {
          cwd: repoRoot,
          lastUserInput: 'Run audit, don\u2019t publish to Pharos.',
          toolCall: { name: 'write_file', args: { Path: join(repoRoot, 'release-audit.md') } },
        }),
      ),
    ).toEqual({});

    // Past-tense recap mentioning Option A and Option B with "Anything else?" is NOT flagged as an unposted decision
    const recapTx = writeTx('agy-recap.jsonl', [
      { type: 'USER_INPUT', content: 'What happened with the rollout decision?' },
      { type: 'PLANNER_RESPONSE', content: 'Option A was rejected, Option B shipped. Anything else?' },
    ]);
    expect(
      JSON.parse(
        runHook(join(agyHooks, 'delivery-guard.mjs'), {
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'What happened with the rollout decision?',
          transcriptPath: recapTx,
        }),
      ),
    ).toEqual({});

    // 5e. Ancestor AGENTS.md walk stops at nested .git repo boundary AND rejects intermediate symlink dirs
    const nestedUnanchoredRepo = join(repoRoot, 'packages', 'child-repo');
    mkdirSync(join(nestedUnanchoredRepo, '.git'), { recursive: true });
    mkdirSync(join(nestedUnanchoredRepo, 'src'), { recursive: true });
    const nestedRepoOrient = JSON.parse(
      runHook(join(agyHooks, 'session-orient.mjs'), { cwd: join(nestedUnanchoredRepo, 'src') }),
    );
    expect(nestedRepoOrient.injectSteps[0].systemMessage.systemMessage).not.toContain('prj_ancestor_pin');
    expect(nestedRepoOrient.injectSteps[0].systemMessage.systemMessage).toContain('pharos:list_projects');

    const symlinkParentHost = makeTempDir('pharos-symlink-mid-');
    symlinkSync(repoRoot, join(symlinkParentHost, 'linked-repo'));
    const symlinkMidOrient = JSON.parse(
      runHook(join(agyHooks, 'session-orient.mjs'), { cwd: join(symlinkParentHost, 'linked-repo', 'apps') }),
    );
    expect(symlinkMidOrient.injectSteps[0].systemMessage.systemMessage).not.toContain('prj_ancestor_pin');

    // 5f. Health inspection checks Antigravity report-nudge.mjs AND Claude PreToolUse matcher applicability
    rmSync(join(agyHooks, 'report-nudge.mjs'));
    expect(inspectLocalAgentSetup(fakeHome).hooks.antigravity?.status).toBe('missing_script');
    const claudeSettingsPath = join(fakeHome, '.claude', 'settings.json');
    const badPreToolSettings = JSON.parse(readFileSync(claudeSettingsPath, 'utf8'));
    badPreToolSettings.hooks.PreToolUse[0].matcher = 'Read';
    writeFileSync(claudeSettingsPath, `${JSON.stringify(badPreToolSettings, null, 2)}\n`);
    expect(inspectLocalAgentSetup(fakeHome).hooks.claude?.status).toBe('unregistered');
  }, 15_000);

  it('manages Codex CLI hooks.json lifecycle safely across user hooks, idempotency, health inspection, --no-hook, and --uninstall', () => {
    const fakeHome = makeTempDir('pharos-codex-hooks-');
    const codexDir = join(fakeHome, '.codex');
    const codexHooksDir = join(codexDir, 'hooks');
    const hooksJsonPath = join(codexDir, 'hooks.json');
    mkdirSync(codexDir, { recursive: true });

    const userStopHook = { type: 'command', command: 'echo user-codex-stop' };
    const initialCodexHooks = {
      hooks: {
        Stop: [{ matcher: '*', hooks: [userStopHook] }],
      },
    };
    writeFileSync(hooksJsonPath, `${JSON.stringify(initialCodexHooks, null, 2)}\n`);

    // Live install registers all 4 Pharos hooks while preserving userStopHook
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      skillSourceDir: skillDir,
    });
    expect(inspectLocalAgentSetup(fakeHome).hooks.codex?.status).toBe('installed');
    expect(existsSync(`${hooksJsonPath}.pre-pharos.bak`)).toBe(true);
    const afterInstall = JSON.parse(readFileSync(hooksJsonPath, 'utf8'));
    expect(afterInstall.hooks.SessionStart).toHaveLength(1);
    expect(afterInstall.hooks.UserPromptSubmit).toHaveLength(1);
    expect(afterInstall.hooks.PreToolUse).toHaveLength(1);
    expect(afterInstall.hooks.Stop).toHaveLength(2);
    expect(afterInstall.hooks.Stop[0]).toEqual({ matcher: '*', hooks: [userStopHook] });

    // Repeat setup is idempotent
    const repeat = runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      skillSourceDir: skillDir,
    });
    expect(repeat.actions.find((a) => a.path === hooksJsonPath)?.action).toBe('preserve');

    // Missing script reports missing_script
    rmSync(join(codexHooksDir, 'pharos-pretool-guard.mjs'));
    expect(inspectLocalAgentSetup(fakeHome).hooks.codex?.status).toBe('missing_script');

    // Reinstall restores script -> --no-hook removes ONLY Pharos hooks while preserving userStopHook
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      skillSourceDir: skillDir,
    });
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(inspectLocalAgentSetup(fakeHome).hooks.codex?.status).toBe('disabled');
    expect(JSON.parse(readFileSync(hooksJsonPath, 'utf8'))).toEqual(initialCodexHooks);
    expect(existsSync(join(codexHooksDir, 'pharos-session-orient.mjs'))).toBe(false);

    // Reinstall then --uninstall cleans everything while preserving userStopHook
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      skillSourceDir: skillDir,
    });
    runSetupCommand({
      userHome: fakeHome,
      agents: ['codex'],
      uninstall: true,
    });
    expect(inspectLocalAgentSetup(fakeHome).hooks.codex?.status).toBe('disabled');
    expect(JSON.parse(readFileSync(hooksJsonPath, 'utf8'))).toEqual(initialCodexHooks);
    expect(existsSync(join(codexHooksDir, 'pharos-delivery-guard.mjs'))).toBe(false);

    // Dry-run and live uninstall agree upfront when an empty hooks/ sits under a 0555 client dir
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      mkdirSync(codexHooksDir, { recursive: true });
      chmodSync(codexDir, 0o555);
      try {
        for (const dryRun of [true, false]) {
          expect(() =>
            runSetupCommand({
              userHome: fakeHome,
              agents: ['codex'],
              uninstall: true,
              dryRun,
            }),
          ).toThrow(/EACCES|permission denied/i);
        }
      } finally {
        chmodSync(codexDir, 0o755);
      }
    }
  });
});
