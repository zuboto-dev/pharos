import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
  hasUnmanagedCodexPharosEntry,
  inspectLocalAgentSetup,
  runSetupCommand,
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

  it('inspectLocalAgentSetup reports detected vs configured local clients read-only without following symlinks', () => {
    const fakeHome = makeTempDir('pharos-inspect-local-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });

    // Initially detected, none configured
    expect(inspectLocalAgentSetup(fakeHome)).toEqual({
      detected: ['antigravity', 'claude', 'codex'],
      configured: [],
    });

    // After setup runs for antigravity + codex, only those two report configured
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'codex'],
      url: 'http://127.0.0.1:4310/mcp',
      skillSourceDir: skillDir,
      writeOut: () => undefined,
    });
    expect(inspectLocalAgentSetup(fakeHome)).toEqual({
      detected: ['antigravity', 'claude', 'codex'],
      configured: ['antigravity', 'codex'],
    });
  });

  it('installs and executes proactive SessionStart hooks for Antigravity and Claude Code safely, preserving user hooks and honoring --no-hook / --uninstall', () => {
    const fakeHome = makeTempDir('pharos-proactive-hooks-');
    const anchoredWs = makeTempDir('pharos-anchored-ws-');
    const plainWs = makeTempDir('pharos-plain-ws-');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });

    // Pre-existing Claude settings with a user hook and unrelated setting
    const claudeSettingsPath = join(fakeHome, '.claude', 'settings.json');
    writeFileSync(
      claudeSettingsPath,
      JSON.stringify(
        {
          permissions: { allow: ['Bash(git status)'] },
          hooks: {
            SessionStart: [
              {
                matcher: 'startup',
                hooks: [{ type: 'command', command: 'echo user-startup-hook' }],
              },
            ],
          },
        },
        null,
        2,
      ),
    );

    // Run setup with workspace project anchor
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'claude'],
      skillSourceDir: skillDir,
      projectId: 'prj_proactive_demo',
      projectDir: anchoredWs,
    });

    // 1. Antigravity hooks.json carries both SessionStart and PostToolUse
    const agyPluginDir = join(fakeHome, '.gemini', 'config', 'plugins', 'pharos');
    const agyHooksJson = JSON.parse(readFileSync(join(agyPluginDir, 'hooks.json'), 'utf8'));
    expect(agyHooksJson['pharos-session-orient']?.SessionStart).toHaveLength(1);
    expect(agyHooksJson['pharos-report-nudge']?.PostToolUse).toHaveLength(1);

    const agyOrientScript = join(agyPluginDir, 'hooks', 'session-orient.mjs');
    const agyAnchoredOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: anchoredWs }),
        encoding: 'utf8',
      }),
    );
    expect(agyAnchoredOut.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(
      'prj_proactive_demo',
    );
    expect(agyAnchoredOut.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(
      'pharos:project_snapshot',
    );

    const agyPlainOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: JSON.stringify({ cwd: plainWs }),
        encoding: 'utf8',
      }),
    );
    expect(agyPlainOut.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(
      'pharos:list_projects',
    );

    // Malformed stdin fails open cleanly to {}
    const agyBadOut = JSON.parse(
      execFileSync(process.execPath, [agyOrientScript], {
        input: '{bad json',
        encoding: 'utf8',
      }),
    );
    expect(agyBadOut).toEqual({});

    // 2. Claude Code settings.json merged Pharos hook alongside user hook and unrelated settings
    const claudeSettings = JSON.parse(readFileSync(claudeSettingsPath, 'utf8'));
    expect(claudeSettings.permissions).toEqual({ allow: ['Bash(git status)'] });
    expect(claudeSettings.hooks.SessionStart).toHaveLength(2);
    expect(claudeSettings.hooks.SessionStart[0].hooks[0].command).toBe('echo user-startup-hook');

    const claudeOrientScript = join(fakeHome, '.claude', 'hooks', 'pharos-session-orient.mjs');
    const claudeAnchoredText = execFileSync(process.execPath, [claudeOrientScript], {
      input: JSON.stringify({ cwd: anchoredWs }),
      encoding: 'utf8',
    });
    expect(claudeAnchoredText).toContain('prj_proactive_demo');
    expect(claudeAnchoredText).toContain('pharos:upsert_progress');

    // Symlinked AGENTS.md is never followed
    const symlinkWs = makeTempDir('pharos-symlink-ws-');
    symlinkSync(join(anchoredWs, 'AGENTS.md'), join(symlinkWs, 'AGENTS.md'));
    const claudeSymlinkText = execFileSync(process.execPath, [claudeOrientScript], {
      input: JSON.stringify({ cwd: symlinkWs }),
      encoding: 'utf8',
    });
    expect(claudeSymlinkText).not.toContain('prj_proactive_demo');
    expect(claudeSymlinkText).toContain('pharos:list_projects');

    // Repeat setup is idempotent
    const secondRun = runSetupCommand({
      userHome: fakeHome,
      agents: ['claude'],
      skillSourceDir: skillDir,
    });
    expect(secondRun.actions.find((a) => a.path === claudeSettingsPath)?.action).toBe('preserve');
    expect(secondRun.actions.find((a) => a.path === claudeOrientScript)?.action).toBe('preserve');

    // --no-hook removes Pharos hooks from both clients while preserving user hooks
    runSetupCommand({
      userHome: fakeHome,
      agents: ['antigravity', 'claude'],
      skillSourceDir: skillDir,
      includeHook: false,
    });
    expect(existsSync(agyOrientScript)).toBe(false);
    expect(existsSync(claudeOrientScript)).toBe(false);
    const afterNoHook = JSON.parse(readFileSync(claudeSettingsPath, 'utf8'));
    expect(afterNoHook.hooks.SessionStart).toHaveLength(1);
    expect(afterNoHook.hooks.SessionStart[0].hooks[0].command).toBe('echo user-startup-hook');

    // Invalid ~/.claude/settings.json aborts atomically before mutating earlier clients
    const badHome = makeTempDir('pharos-bad-claude-settings-');
    mkdirSync(join(badHome, '.gemini'), { recursive: true });
    mkdirSync(join(badHome, '.claude'), { recursive: true });
    writeFileSync(join(badHome, '.claude', 'settings.json'), '{"hooks": "invalid"}');
    expect(() =>
      runSetupCommand({
        userHome: badHome,
        agents: ['antigravity', 'claude'],
        skillSourceDir: skillDir,
      }),
    ).toThrow(/Invalid "hooks" field/);
    expect(existsSync(join(badHome, '.gemini', 'config', 'plugins', 'pharos'))).toBe(false);
  });
});
