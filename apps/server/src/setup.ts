import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type SupportedAgentClient = 'antigravity' | 'claude' | 'codex' | 'cursor';

export const SUPPORTED_AGENT_CLIENTS: readonly SupportedAgentClient[] = [
  'antigravity',
  'claude',
  'codex',
  'cursor',
] as const;

export interface SetupCommandOptions {
  agents?: SupportedAgentClient[];
  url?: string;
  token?: string;
  /** Name of an environment variable holding the Bearer token (avoids shell history exposure). */
  tokenEnv?: string;
  projectId?: string;
  projectDir?: string;
  includeHook?: boolean;
  dryRun?: boolean;
  uninstall?: boolean;
  /** Override OS home directory (primarily for isolated tests). */
  userHome?: string;
  /** Override bundled pharos-reporter skill source directory (primarily for tests). */
  skillSourceDir?: string;
  /** Override environment lookup (primarily for tests). */
  env?: NodeJS.ProcessEnv;
  writeOut?: (line: string) => void;
}

export interface SetupActionRecord {
  client: SupportedAgentClient | 'workspace';
  action: 'create' | 'update' | 'preserve' | 'remove' | 'skip';
  path: string;
  detail: string;
}

export interface SetupResult {
  detectedClients: SupportedAgentClient[];
  targetClients: SupportedAgentClient[];
  actions: SetupActionRecord[];
  dryRun: boolean;
  uninstall: boolean;
}

const DEFAULT_MCP_URL = 'http://127.0.0.1:4310/mcp';
const RULE_BEGIN = '<!-- pharos:begin -->';
const RULE_END = '<!-- pharos:end -->';
const PROJECT_BEGIN = '<!-- pharos:project:begin -->';
const PROJECT_END = '<!-- pharos:project:end -->';
const CODEX_MCP_BEGIN = '# pharos:mcp:begin';
const CODEX_MCP_END = '# pharos:mcp:end';
const MANAGED_SKILL_MARKER = '.pharos-managed';

export const PHAROS_AGENT_RULES = [
  '# Pharos Workspace Reporting Rules',
  '',
  'Pharos is the owner’s live project briefing room and decision board, connected through the 7-tool `pharos` MCP server (`list_projects`, `project_snapshot`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`).',
  '',
  '## How to Report Work Fluently',
  '- **Do not leave deliverables only in local files or chat:** Keep code and raw working notes in the workspace, but whenever you finish a milestone, research synthesis, audit, plan, or evaluation, report the owner-facing outcome in Pharos.',
  '- **Speak in human-readable titles, never raw IDs:** When talking to the owner in chat, writing report prose, or posting comments, always refer to projects, stages, tasks, reports, files, and decisions by their **human-readable title** (e.g., *"Edutainment Short-Form Video"*, *"Video & Audio Streaming Live"*), never bare internal IDs (`prj_…`, `stg_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`, `cmt_…`). Keep IDs strictly inside tool parameters, `data-file-id` attributes, or Markdown link targets like `[Report Title](doc_…)` / `[File Name](file_…)` so the owner only ever reads natural titles.',
  '- **Map to the right project first:** Check any Pharos project ID in the workspace `AGENTS.md` or call `list_projects` before creating a project or subproject. Call `project_snapshot` first so you reuse existing stages, topics, and IDs.',
  '- **Track tasks cleanly:** Claim active tasks with `upsert_progress` (`claim: { agent }`), leave hand-offs or blockers as addressed comments, and mark completed tasks `done` with `outcomes`.',
  '- **Keep comments short and link reports:** Comment space is narrow — keep every comment crisp and readable (1–3 sentences, ≤ 280 chars). For long findings, audits, or logs, publish a visual report (`publish_document`) or attach a file (`attach_file`) and link it by readable title (`[Report Title](doc_…)`, `[File Name](file_…)`, `[label](url)`, or the exact title in quotes — Pharos auto-links it) rather than writing bare IDs in text. Address engineering hand-offs to a specific peer (`to: "claude" | "codex" | "gemini"`); use `to: "owner"` or `"all"` only when the owner needs to read or act. Normal comments clear automatically like blue dots when the owner opens the thread — pass `requiresAck: true` only when you explicitly need the owner to confirm reading a note.',
  '- **Attach key source files & media:** Register deliverable files via `attach_file` under a clear topic (`fileType`: `pdf` | `image` | `video` | `audio` | `spreadsheet` | `document` | `note`). On remote or container Pharos hosts, upload small text/images with `contentText` or `contentBase64`; for videos, audio, or large binaries (> 1 MB), register metadata with `attach_file` and stream bytes via `PUT /api/files/<id>/content` (up to 100 MB, HTTP 206 range streaming, playable inline and via `<video controls src="/api/files/<id>/content">` in reports).',
  '- **Publish calm visual briefs:** Load the `pharos-reporter` skill and call `publish_document` using the Swiss Base Kit (`<main class="page pharos-editorial">`), declarative diagrams (`data-pharos-diagram`) or charts (`data-pharos-chart`), plain-English `data-explain`/`data-tip` notes for jargon, and zero quality warnings.',
  '- **Surface decisions in one click:** Whenever work needs an owner choice, post an `ask_decision` card (2–3 concrete options, trade-offs, and a recommended default) linked to the report rather than burying questions in chat.',
].join('\n');

const ANTIGRAVITY_REPORT_NUDGE_HOOK = `#!/usr/bin/env node
// Lightweight PostToolUse hook for Antigravity: nudges agents to publish owner-facing
// Markdown deliverables to Pharos without interrupting normal code or docs edits.
import { basename } from 'node:path';

const IGNORED_FILES = new Set([
  'readme.md',
  'changelog.md',
  'contributing.md',
  'license.md',
  'security.md',
  'code_of_conduct.md',
  'agents.md',
  'gemini.md',
  'claude.md',
  'skill.md',
  'next.md',
  'product.md',
  'review.md',
]);

const REPORT_NAME_RE =
  /(^|[-_.\\s])(report|summary|eval|evaluation|audit|plan|research|brief|scorecard|analysis|proposal|findings|synthesis|retrospective|postmortem)([-_.\\s.]|$)/i;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
});
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(raw || '{}');
    if (payload.error) {
      process.stdout.write('{}\\n');
      return;
    }
    const filePath = String(payload?.toolCall?.args?.Path || payload?.toolCall?.args?.path || '');
    const normalized = filePath.replace(/\\\\/g, '/');
    const name = basename(normalized);
    const lower = name.toLowerCase();
    const isIgnoredDir =
      normalized.includes('/.gemini/') ||
      normalized.includes('/site/docs-src/') ||
      normalized.includes('/.claude/');

    if (
      !lower.endsWith('.md') ||
      IGNORED_FILES.has(lower) ||
      isIgnoredDir ||
      !REPORT_NAME_RE.test(name)
    ) {
      process.stdout.write('{}\\n');
      return;
    }

    const message =
      'Created file.\\n\\n[Pharos] You wrote a local Markdown deliverable (' +
      name +
      '). If this is meant for the owner, register it with pharos:attach_file and publish a 30-second visual brief via pharos:publish_document (load the pharos-reporter skill) rather than leaving it only in a local file.';
    process.stdout.write(JSON.stringify({ overwriteResult: message }) + '\\n');
  } catch {
    process.stdout.write('{}\\n');
  }
});
`;

export function resolveBundledSkillDir(override?: string): string {
  if (override) {
    const resolved = resolve(override);
    if (!existsSync(join(resolved, 'SKILL.md'))) {
      throw new Error(`Bundled pharos-reporter skill not found at ${resolved}`);
    }
    return resolved;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../../skills/pharos-reporter'),
    resolve(here, '../../skills/pharos-reporter'),
    resolve(here, '../skills/pharos-reporter'),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'SKILL.md'))) return dir;
  }
  throw new Error(
    `Could not locate bundled skills/pharos-reporter directory (checked: ${candidates.join(', ')}).`,
  );
}

export function detectInstalledAgentClients(userHome: string): SupportedAgentClient[] {
  const found: SupportedAgentClient[] = [];
  if (existsSync(join(userHome, '.gemini'))) found.push('antigravity');
  if (existsSync(join(userHome, '.claude')) || existsSync(join(userHome, '.claude.json'))) {
    found.push('claude');
  }
  if (existsSync(join(userHome, '.codex'))) found.push('codex');
  if (existsSync(join(userHome, '.cursor'))) found.push('cursor');
  return found;
}

export function upsertManagedBlock(
  existing: string,
  beginMarker: string,
  endMarker: string,
  body: string,
  fileLabel = 'file',
): { content: string; changed: boolean; created: boolean } {
  const startIdx = existing.indexOf(beginMarker);
  const endIdx = existing.indexOf(endMarker);

  if ((startIdx >= 0 && endIdx < 0) || (startIdx < 0 && endIdx >= 0) || (startIdx >= 0 && endIdx < startIdx)) {
    throw new Error(
      `Unbalanced Pharos managed markers (${beginMarker} / ${endMarker}) in ${fileLabel}. Repair or remove the partial marker before re-running setup.`,
    );
  }

  const block = `${beginMarker}\n${body.trim()}\n${endMarker}`;
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + endMarker.length);
    const next = `${before}${block}${after}`;
    return { content: next, changed: next !== existing, created: false };
  }

  const trimmed = existing.trimEnd();
  const next = trimmed.length > 0 ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  return { content: next, changed: true, created: trimmed.length === 0 };
}

export function removeManagedBlock(
  existing: string,
  beginMarker: string,
  endMarker: string,
  fileLabel = 'file',
): { content: string; removed: boolean } {
  const startIdx = existing.indexOf(beginMarker);
  const endIdx = existing.indexOf(endMarker);
  if ((startIdx >= 0 && endIdx < 0) || (startIdx < 0 && endIdx >= 0) || (startIdx >= 0 && endIdx < startIdx)) {
    throw new Error(
      `Unbalanced Pharos managed markers (${beginMarker} / ${endMarker}) in ${fileLabel}. Repair or remove the partial marker before uninstalling.`,
    );
  }
  if (startIdx < 0) {
    return { content: existing, removed: false };
  }
  const before = existing.slice(0, startIdx).trimEnd();
  const after = existing.slice(endIdx + endMarker.length).trimStart();
  const joined = [before, after].filter(Boolean).join('\n\n');
  return { content: joined ? `${joined}\n` : '', removed: true };
}

function validateMcpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid --url "${rawUrl}": expected an http:// or https:// MCP endpoint URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid --url "${rawUrl}": protocol must be http: or https:.`);
  }
  return parsed.toString();
}

function resolveAuthToken(options: SetupCommandOptions): string | undefined {
  if (options.token && options.tokenEnv) {
    throw new Error('Specify either --token or --token-env, not both.');
  }
  if (options.tokenEnv) {
    const envName = options.tokenEnv.trim();
    const envSource = options.env ?? process.env;
    const value = envSource[envName]?.trim();
    if (!value) {
      throw new Error(`Environment variable "${envName}" (from --token-env) is empty or not set.`);
    }
    return value;
  }
  return options.token;
}

function safeParseJsonConfig(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) return {};
  const raw = readFileSync(configPath, 'utf8').trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Deliberately omit raw JSON snippet from error message so tokens/secrets are never echoed.
    throw new Error(
      `Invalid JSON in ${configPath}. Fix the JSON syntax manually before running pharos setup.`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object at top level in ${configPath}.`);
  }
  return parsed as Record<string, unknown>;
}

function ensureDir(dir: string, dryRun: boolean): void {
  if (!dryRun) mkdirSync(dir, { recursive: true });
}

function writeAtomicTextFile(
  path: string,
  content: string,
  dryRun: boolean,
  options?: { mode?: number; backupOnce?: boolean },
): void {
  if (dryRun) return;
  // Follow symlinks (e.g. dotfile-managed ~/.claude/CLAUDE.md) so the symlink stays intact.
  let targetPath = path;
  if (existsSync(path)) {
    try {
      if (lstatSync(path).isSymbolicLink()) {
        targetPath = realpathSync(path);
      }
    } catch {
      targetPath = path;
    }
  }
  mkdirSync(dirname(targetPath), { recursive: true });

  // Preserve tighter permissions from existing files (e.g. 0600 files holding other servers' secrets).
  let existingMode: number | undefined;
  if (existsSync(targetPath) && process.platform !== 'win32') {
    try {
      existingMode = statSync(targetPath).mode & 0o777;
    } catch {
      existingMode = undefined;
    }
  }

  let effectiveMode = options?.mode ?? existingMode;
  if (existingMode !== undefined && options?.mode !== undefined) {
    // Keep the stricter permission bits (never widen a 0600 file to 0644).
    effectiveMode = existingMode & options.mode;
    if ((effectiveMode & 0o600) === 0) {
      effectiveMode = options.mode;
    }
  }

  if (options?.backupOnce && existsSync(targetPath)) {
    const bakPath = `${targetPath}.pre-pharos.bak`;
    if (!existsSync(bakPath)) {
      const existing = readFileSync(targetPath);
      writeFileSync(bakPath, existing, { mode: 0o600 });
      if (process.platform !== 'win32') {
        try {
          chmodSync(bakPath, 0o600);
        } catch {
          /* ignore chmod errors on unsupported filesystems */
        }
      }
    }
  }

  const tmpPath = `${targetPath}.pharos-tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  // Create temp file with restrictive mode from the start (no 0644 window before rename).
  writeFileSync(tmpPath, content, {
    encoding: 'utf8',
    ...(effectiveMode !== undefined ? { mode: effectiveMode } : {}),
  });
  if (effectiveMode !== undefined && process.platform !== 'win32') {
    try {
      chmodSync(tmpPath, effectiveMode);
    } catch {
      /* ignore chmod errors on unsupported filesystems */
    }
  }
  renameSync(tmpPath, targetPath);
}

function isPharosManagedDir(dir: string): boolean {
  return existsSync(join(dir, MANAGED_SKILL_MARKER));
}

function syncManagedSkillCopy(
  sourceDir: string,
  targetDir: string,
  client: SupportedAgentClient,
  dryRun: boolean,
  actions: SetupActionRecord[],
): void {
  const existed = existsSync(targetDir);
  if (existed && !isPharosManagedDir(targetDir)) {
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail:
        'existing skill folder has no .pharos-managed marker; left untouched (remove it or add .pharos-managed to let pharos setup manage it)',
    });
    return;
  }

  if (!dryRun) {
    mkdirSync(dirname(targetDir), { recursive: true });
    rmSync(targetDir, { recursive: true, force: true });
    cpSync(sourceDir, targetDir, { recursive: true, dereference: true });
    writeFileSync(
      join(targetDir, MANAGED_SKILL_MARKER),
      'Managed by `pharos setup`. Delete this file if you customize this folder manually.\n',
      'utf8',
    );
  }
  actions.push({
    client,
    action: existed ? 'update' : 'create',
    path: targetDir,
    detail: 'pharos-reporter skill (SKILL.md, style guide, examples)',
  });
}

function removeManagedSkillDir(
  targetDir: string,
  client: SupportedAgentClient,
  dryRun: boolean,
  actions: SetupActionRecord[],
  label: string,
): void {
  if (!existsSync(targetDir)) return;
  if (!isPharosManagedDir(targetDir)) {
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail: `kept ${label} (not managed by pharos setup)`,
    });
    return;
  }
  if (!dryRun) rmSync(targetDir, { recursive: true, force: true });
  actions.push({
    client,
    action: 'remove',
    path: targetDir,
    detail: `removed ${label}`,
  });
}

function upsertMcpJsonConfig(options: {
  client: SupportedAgentClient;
  configPath: string;
  url?: string;
  token?: string;
  includeHttpType: boolean;
  dryRun: boolean;
  actions: SetupActionRecord[];
}): void {
  const { client, configPath, url, token, includeHttpType, dryRun, actions } = options;
  const existed = existsSync(configPath);
  const doc = safeParseJsonConfig(configPath);

  const servers =
    doc.mcpServers && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers)
      ? ({ ...(doc.mcpServers as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  const hasExisting = Object.prototype.hasOwnProperty.call(servers, 'pharos');
  const explicitOverride = url !== undefined || token !== undefined;

  if (hasExisting && !explicitOverride) {
    actions.push({
      client,
      action: 'preserve',
      path: configPath,
      detail: 'existing mcpServers.pharos entry preserved untouched',
    });
    return;
  }

  const existingEntry =
    hasExisting && typeof servers.pharos === 'object' && servers.pharos !== null
      ? (servers.pharos as Record<string, unknown>)
      : {};
  const existingUrl = typeof existingEntry.url === 'string' ? existingEntry.url : DEFAULT_MCP_URL;
  const targetUrl = url ? validateMcpUrl(url) : existingUrl;

  const nextEntry: Record<string, unknown> = includeHttpType
    ? { type: 'http', url: targetUrl }
    : { url: targetUrl };

  const existingHeaders =
    typeof existingEntry.headers === 'object' && existingEntry.headers !== null
      ? (existingEntry.headers as Record<string, unknown>)
      : undefined;

  if (token) {
    nextEntry.headers = {
      ...(existingHeaders ?? {}),
      Authorization: `Bearer ${token}`,
    };
  } else if (existingHeaders) {
    // Never silently drop an existing Authorization header when only --url changes.
    nextEntry.headers = existingHeaders;
  }

  servers.pharos = nextEntry;
  doc.mcpServers = servers;

  const hasAuthHeader = Boolean(nextEntry.headers);
  writeAtomicTextFile(configPath, `${JSON.stringify(doc, null, 2)}\n`, dryRun, {
    ...(hasAuthHeader ? { mode: 0o600 } : {}),
    backupOnce: existed,
  });
  actions.push({
    client,
    action: existed ? 'update' : 'create',
    path: configPath,
    detail: `mcpServers.pharos -> ${targetUrl}${hasAuthHeader ? ' (Bearer auth configured)' : ''}`,
  });
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Detects any valid TOML declaration of `mcp_servers.pharos` outside Pharos's managed block:
 * - `[mcp_servers.pharos]` / `[mcp_servers."pharos"]` / `[mcp_servers.'pharos']` (or sub-tables)
 * - `mcp_servers.pharos... = ...` (dotted key form, quoted or unquoted)
 * - `pharos = ...` (or `"pharos" = ...` / `'pharos' = ...`) inside a `[mcp_servers]` table
 */
export function hasUnmanagedCodexPharosEntry(tomlText: string): boolean {
  let currentSection = '';
  const pharosTableRe =
    /^\s*\[\s*(?:["']?mcp_servers["']?)\s*\.\s*(?:pharos|"pharos"|'pharos')(\s*\.|\s*\])/;
  const dottedKeyRe =
    /^\s*(?:["']?mcp_servers["']?)\s*\.\s*(?:pharos|"pharos"|'pharos')(?:\s*\.|\s*=)/;
  const sectionHeaderRe = /^\s*\[([^\]]+)\]/;
  const pharosKeyInSectionRe = /^\s*(?:pharos|"pharos"|'pharos')\s*(?:\.|=)/;

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (pharosTableRe.test(line) || dottedKeyRe.test(line)) {
      return true;
    }
    const secMatch = line.match(sectionHeaderRe);
    if (secMatch?.[1]) {
      currentSection = secMatch[1].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    if (currentSection === 'mcp_servers' && pharosKeyInSectionRe.test(line)) {
      return true;
    }
  }
  return false;
}

function upsertCodexMcpToml(options: {
  configPath: string;
  url?: string;
  token?: string;
  dryRun: boolean;
  actions: SetupActionRecord[];
}): void {
  const { configPath, url, token, dryRun, actions } = options;
  const existed = existsSync(configPath);
  const existing = existed ? readFileSync(configPath, 'utf8') : '';
  const hasManagedBlock = existing.includes(CODEX_MCP_BEGIN);
  const hasUnmanagedTable = !hasManagedBlock && hasUnmanagedCodexPharosEntry(existing);
  const explicitOverride = url !== undefined || token !== undefined;

  if ((hasManagedBlock || hasUnmanagedTable) && !explicitOverride) {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: configPath,
      detail: 'existing [mcp_servers.pharos] entry preserved untouched',
    });
    return;
  }

  if (hasUnmanagedTable && explicitOverride) {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: configPath,
      detail: 'existing unmanaged [mcp_servers.pharos] table preserved; edit config.toml manually to change it',
    });
    return;
  }

  // Extract existing url / Authorization inside our managed block if updating only one field
  let existingUrl = DEFAULT_MCP_URL;
  let existingAuth: string | undefined;
  if (hasManagedBlock) {
    const start = existing.indexOf(CODEX_MCP_BEGIN);
    const end = existing.indexOf(CODEX_MCP_END);
    if (end > start) {
      const slice = existing.slice(start, end);
      const urlMatch = slice.match(/^\s*url\s*=\s*"([^"]+)"/m);
      if (urlMatch?.[1]) existingUrl = urlMatch[1];
      const authMatch = slice.match(/^\s*Authorization\s*=\s*"([^"]+)"/m);
      if (authMatch?.[1]) existingAuth = authMatch[1];
    }
  }

  const targetUrl = url ? validateMcpUrl(url) : existingUrl;
  const authValue = token ? `Bearer ${token}` : existingAuth;

  const lines = ['[mcp_servers.pharos]', `url = "${escapeTomlString(targetUrl)}"`];
  if (authValue) {
    lines.push('', '[mcp_servers.pharos.http_headers]', `Authorization = "${escapeTomlString(authValue)}"`);
  }

  const merged = upsertManagedBlock(
    existing,
    CODEX_MCP_BEGIN,
    CODEX_MCP_END,
    lines.join('\n'),
    configPath,
  );
  if (merged.changed) {
    writeAtomicTextFile(configPath, merged.content, dryRun, {
      ...(authValue ? { mode: 0o600 } : {}),
      backupOnce: existed,
    });
    actions.push({
      client: 'codex',
      action: existed ? 'update' : 'create',
      path: configPath,
      detail: `[mcp_servers.pharos] -> ${targetUrl}${authValue ? ' (Bearer auth configured)' : ''}`,
    });
  } else {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: configPath,
      detail: '[mcp_servers.pharos] already up to date',
    });
  }
}

function prevalidateTargets(
  userHome: string,
  targetClients: readonly SupportedAgentClient[],
  options: { projectId?: string; projectDir?: string; uninstall: boolean },
): void {
  // Validate JSON configs and managed-marker integrity up front so a broken file never leaves
  // earlier clients partially mutated.
  if (!options.uninstall) {
    for (const client of targetClients) {
      if (client === 'antigravity') {
        safeParseJsonConfig(join(userHome, '.gemini', 'config', 'mcp_config.json'));
      } else if (client === 'claude') {
        safeParseJsonConfig(join(userHome, '.claude.json'));
        const claudeMd = join(userHome, '.claude', 'CLAUDE.md');
        if (existsSync(claudeMd)) {
          upsertManagedBlock(readFileSync(claudeMd, 'utf8'), RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, claudeMd);
        }
      } else if (client === 'codex') {
        const agentsMd = join(userHome, '.codex', 'AGENTS.md');
        if (existsSync(agentsMd)) {
          upsertManagedBlock(readFileSync(agentsMd, 'utf8'), RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, agentsMd);
        }
        const tomlPath = join(userHome, '.codex', 'config.toml');
        if (existsSync(tomlPath)) {
          upsertManagedBlock(readFileSync(tomlPath, 'utf8'), CODEX_MCP_BEGIN, CODEX_MCP_END, '', tomlPath);
        }
      } else if (client === 'cursor') {
        safeParseJsonConfig(join(userHome, '.cursor', 'mcp.json'));
      }
    }
  } else {
    for (const client of targetClients) {
      if (client === 'claude') {
        const claudeMd = join(userHome, '.claude', 'CLAUDE.md');
        if (existsSync(claudeMd)) {
          removeManagedBlock(readFileSync(claudeMd, 'utf8'), RULE_BEGIN, RULE_END, claudeMd);
        }
      } else if (client === 'codex') {
        const agentsMd = join(userHome, '.codex', 'AGENTS.md');
        if (existsSync(agentsMd)) {
          removeManagedBlock(readFileSync(agentsMd, 'utf8'), RULE_BEGIN, RULE_END, agentsMd);
        }
      }
    }
  }

  if (options.projectId) {
    const agentsPath = join(resolve(options.projectDir ?? process.cwd()), 'AGENTS.md');
    if (existsSync(agentsPath)) {
      const raw = readFileSync(agentsPath, 'utf8');
      if (options.uninstall) {
        removeManagedBlock(raw, PROJECT_BEGIN, PROJECT_END, agentsPath);
      } else {
        upsertManagedBlock(raw, PROJECT_BEGIN, PROJECT_END, '', agentsPath);
      }
    }
  }
}

function setupAntigravity(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; includeHook: boolean; dryRun: boolean },
  actions: SetupActionRecord[],
): void {
  const configDir = join(userHome, '.gemini', 'config');
  const pluginDir = join(configDir, 'plugins', 'pharos');
  const pluginExisted = existsSync(pluginDir);

  ensureDir(pluginDir, opts.dryRun);
  writeAtomicTextFile(
    join(pluginDir, MANAGED_SKILL_MARKER),
    'Managed by `pharos setup`. Delete this file if you customize this plugin manually.\n',
    opts.dryRun,
  );
  writeAtomicTextFile(
    join(pluginDir, 'plugin.json'),
    `${JSON.stringify(
      {
        name: 'pharos',
        author: 'Pharos',
        homepage: 'https://pharos.zuboto.com',
        repository: 'https://github.com/zuboto-dev/pharos',
      },
      null,
      2,
    )}\n`,
    opts.dryRun,
  );
  actions.push({
    client: 'antigravity',
    action: pluginExisted ? 'update' : 'create',
    path: join(pluginDir, 'plugin.json'),
    detail: 'Antigravity global Pharos plugin manifest',
  });

  writeAtomicTextFile(join(pluginDir, 'rules', 'AGENTS.md'), `${PHAROS_AGENT_RULES}\n`, opts.dryRun);
  actions.push({
    client: 'antigravity',
    action: pluginExisted ? 'update' : 'create',
    path: join(pluginDir, 'rules', 'AGENTS.md'),
    detail: 'always-on Pharos reporting rules across all workspaces',
  });

  syncManagedSkillCopy(
    skillSourceDir,
    join(pluginDir, 'skills', 'pharos-reporter'),
    'antigravity',
    opts.dryRun,
    actions,
  );

  const hooksJsonPath = join(pluginDir, 'hooks.json');
  const hookScriptPath = join(pluginDir, 'hooks', 'report-nudge.mjs');
  if (opts.includeHook) {
    writeAtomicTextFile(hookScriptPath, ANTIGRAVITY_REPORT_NUDGE_HOOK, opts.dryRun, { mode: 0o755 });
    writeAtomicTextFile(
      hooksJsonPath,
      `${JSON.stringify(
        {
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
        },
        null,
        2,
      )}\n`,
      opts.dryRun,
    );
    actions.push({
      client: 'antigravity',
      action: pluginExisted ? 'update' : 'create',
      path: hooksJsonPath,
      detail: 'gentle PostToolUse reminder when writing local report Markdown files',
    });
  } else if (existsSync(hooksJsonPath) || existsSync(hookScriptPath)) {
    if (!opts.dryRun) {
      rmSync(hooksJsonPath, { force: true });
      rmSync(join(pluginDir, 'hooks'), { recursive: true, force: true });
    }
    actions.push({
      client: 'antigravity',
      action: 'remove',
      path: hooksJsonPath,
      detail: 'removed report-nudge hook (--no-hook)',
    });
  }

  upsertMcpJsonConfig({
    client: 'antigravity',
    configPath: join(configDir, 'mcp_config.json'),
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    includeHttpType: false,
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallAntigravity(userHome: string, dryRun: boolean, actions: SetupActionRecord[]): void {
  const configDir = join(userHome, '.gemini', 'config');
  const pluginDir = join(configDir, 'plugins', 'pharos');
  if (existsSync(pluginDir)) {
    if (!isPharosManagedDir(pluginDir)) {
      actions.push({
        client: 'antigravity',
        action: 'preserve',
        path: pluginDir,
        detail: 'kept Antigravity Pharos plugin folder (no .pharos-managed marker)',
      });
    } else {
      if (!dryRun) rmSync(pluginDir, { recursive: true, force: true });
      actions.push({
        client: 'antigravity',
        action: 'remove',
        path: pluginDir,
        detail: 'removed Antigravity Pharos plugin',
      });
    }
  } else {
    actions.push({
      client: 'antigravity',
      action: 'skip',
      path: pluginDir,
      detail: 'plugin not installed',
    });
  }
  const mcpPath = join(configDir, 'mcp_config.json');
  if (existsSync(mcpPath)) {
    actions.push({
      client: 'antigravity',
      action: 'preserve',
      path: mcpPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function setupClaude(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; dryRun: boolean },
  actions: SetupActionRecord[],
): void {
  syncManagedSkillCopy(
    skillSourceDir,
    join(userHome, '.claude', 'skills', 'pharos-reporter'),
    'claude',
    opts.dryRun,
    actions,
  );

  const claudeMdPath = join(userHome, '.claude', 'CLAUDE.md');
  const existed = existsSync(claudeMdPath);
  const existing = existed ? readFileSync(claudeMdPath, 'utf8') : '';
  const merged = upsertManagedBlock(existing, RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, claudeMdPath);
  if (merged.changed) {
    writeAtomicTextFile(claudeMdPath, merged.content, opts.dryRun, { backupOnce: existed });
    actions.push({
      client: 'claude',
      action: merged.created ? 'create' : 'update',
      path: claudeMdPath,
      detail: 'managed Pharos reporting rules block',
    });
  } else {
    actions.push({
      client: 'claude',
      action: 'preserve',
      path: claudeMdPath,
      detail: 'managed Pharos rules block already up to date',
    });
  }

  upsertMcpJsonConfig({
    client: 'claude',
    configPath: join(userHome, '.claude.json'),
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    includeHttpType: true,
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallClaude(userHome: string, dryRun: boolean, actions: SetupActionRecord[]): void {
  removeManagedSkillDir(
    join(userHome, '.claude', 'skills', 'pharos-reporter'),
    'claude',
    dryRun,
    actions,
    'Claude pharos-reporter skill',
  );
  const claudeMdPath = join(userHome, '.claude', 'CLAUDE.md');
  if (existsSync(claudeMdPath)) {
    const res = removeManagedBlock(readFileSync(claudeMdPath, 'utf8'), RULE_BEGIN, RULE_END, claudeMdPath);
    if (res.removed) {
      writeAtomicTextFile(claudeMdPath, res.content, dryRun);
      actions.push({
        client: 'claude',
        action: 'remove',
        path: claudeMdPath,
        detail: 'removed managed Pharos rules block (user instructions preserved)',
      });
    }
  }
  const claudeJsonPath = join(userHome, '.claude.json');
  if (existsSync(claudeJsonPath)) {
    actions.push({
      client: 'claude',
      action: 'preserve',
      path: claudeJsonPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function setupCodex(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; dryRun: boolean; skipSharedSkill: boolean },
  actions: SetupActionRecord[],
): void {
  if (!opts.skipSharedSkill) {
    syncManagedSkillCopy(
      skillSourceDir,
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'codex',
      opts.dryRun,
      actions,
    );
  }

  const agentsMdPath = join(userHome, '.codex', 'AGENTS.md');
  const existed = existsSync(agentsMdPath);
  const existing = existed ? readFileSync(agentsMdPath, 'utf8') : '';
  const merged = upsertManagedBlock(existing, RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, agentsMdPath);
  if (merged.changed) {
    writeAtomicTextFile(agentsMdPath, merged.content, opts.dryRun, { backupOnce: existed });
    actions.push({
      client: 'codex',
      action: merged.created ? 'create' : 'update',
      path: agentsMdPath,
      detail: 'managed Pharos reporting rules block',
    });
  } else {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: agentsMdPath,
      detail: 'managed Pharos rules block already up to date',
    });
  }

  upsertCodexMcpToml({
    configPath: join(userHome, '.codex', 'config.toml'),
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallCodex(
  userHome: string,
  dryRun: boolean,
  removeSharedSkill: boolean,
  actions: SetupActionRecord[],
): void {
  const agentsMdPath = join(userHome, '.codex', 'AGENTS.md');
  if (existsSync(agentsMdPath)) {
    const res = removeManagedBlock(readFileSync(agentsMdPath, 'utf8'), RULE_BEGIN, RULE_END, agentsMdPath);
    if (res.removed) {
      writeAtomicTextFile(agentsMdPath, res.content, dryRun);
      actions.push({
        client: 'codex',
        action: 'remove',
        path: agentsMdPath,
        detail: 'removed managed Pharos rules block',
      });
    }
  }
  if (removeSharedSkill) {
    removeManagedSkillDir(
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'codex',
      dryRun,
      actions,
      'shared pharos-reporter skill',
    );
  } else {
    const sharedSkill = join(userHome, '.agents', 'skills', 'pharos-reporter');
    if (existsSync(sharedSkill)) {
      actions.push({
        client: 'codex',
        action: 'preserve',
        path: sharedSkill,
        detail: 'kept shared pharos-reporter skill (still used by another configured client)',
      });
    }
  }
  const tomlPath = join(userHome, '.codex', 'config.toml');
  if (existsSync(tomlPath)) {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: tomlPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function setupCursor(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; dryRun: boolean; skipSharedSkill: boolean },
  actions: SetupActionRecord[],
): void {
  const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
  const existed = existsSync(rulePath);
  const mdc = [
    '---',
    'description: Report deliverables, progress, visual briefs, and owner decisions to Pharos via MCP',
    'alwaysApply: true',
    '---',
    '',
    PHAROS_AGENT_RULES,
    '',
  ].join('\n');
  const existingRule = existed ? readFileSync(rulePath, 'utf8') : '';
  if (existingRule !== mdc) {
    writeAtomicTextFile(rulePath, mdc, opts.dryRun, { backupOnce: existed });
    actions.push({
      client: 'cursor',
      action: existed ? 'update' : 'create',
      path: rulePath,
      detail: 'alwaysApply Cursor rule for Pharos reporting',
    });
  } else {
    actions.push({
      client: 'cursor',
      action: 'preserve',
      path: rulePath,
      detail: 'Cursor Pharos rule already up to date',
    });
  }

  if (!opts.skipSharedSkill) {
    syncManagedSkillCopy(
      skillSourceDir,
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'cursor',
      opts.dryRun,
      actions,
    );
  }

  upsertMcpJsonConfig({
    client: 'cursor',
    configPath: join(userHome, '.cursor', 'mcp.json'),
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    includeHttpType: false,
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallCursor(
  userHome: string,
  dryRun: boolean,
  removeSharedSkill: boolean,
  actions: SetupActionRecord[],
): void {
  const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
  if (existsSync(rulePath)) {
    if (!dryRun) rmSync(rulePath, { force: true });
    actions.push({
      client: 'cursor',
      action: 'remove',
      path: rulePath,
      detail: 'removed Cursor Pharos rule',
    });
  }
  if (removeSharedSkill) {
    removeManagedSkillDir(
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'cursor',
      dryRun,
      actions,
      'shared pharos-reporter skill',
    );
  } else {
    const sharedSkill = join(userHome, '.agents', 'skills', 'pharos-reporter');
    if (existsSync(sharedSkill)) {
      actions.push({
        client: 'cursor',
        action: 'preserve',
        path: sharedSkill,
        detail: 'kept shared pharos-reporter skill (still used by another configured client)',
      });
    }
  }
  const mcpPath = join(userHome, '.cursor', 'mcp.json');
  if (existsSync(mcpPath)) {
    actions.push({
      client: 'cursor',
      action: 'preserve',
      path: mcpPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function configureWorkspaceProjectAnchor(
  projectId: string,
  projectDir: string,
  opts: { dryRun: boolean; uninstall: boolean },
  actions: SetupActionRecord[],
): void {
  const agentsPath = join(resolve(projectDir), 'AGENTS.md');
  const existed = existsSync(agentsPath);
  const existing = existed ? readFileSync(agentsPath, 'utf8') : '';

  if (opts.uninstall) {
    const res = removeManagedBlock(existing, PROJECT_BEGIN, PROJECT_END, agentsPath);
    if (res.removed) {
      writeAtomicTextFile(agentsPath, res.content, opts.dryRun);
      actions.push({
        client: 'workspace',
        action: 'remove',
        path: agentsPath,
        detail: 'removed Pharos project mapping block',
      });
    }
    return;
  }

  const blockBody = [
    '## Pharos Project Mapping',
    `- **Pharos Project ID:** \`${projectId}\``,
    `- Report progress, attached deliverables, visual briefs, and owner decisions for this workspace to Pharos project \`${projectId}\` (or create subprojects with \`parentProjectId: "${projectId}"\`) using the \`pharos\` MCP tools.`,
  ].join('\n');

  const merged = upsertManagedBlock(existing, PROJECT_BEGIN, PROJECT_END, blockBody, agentsPath);
  if (merged.changed) {
    writeAtomicTextFile(agentsPath, merged.content, opts.dryRun, { backupOnce: existed });
    actions.push({
      client: 'workspace',
      action: merged.created ? 'create' : 'update',
      path: agentsPath,
      detail: `anchored workspace to Pharos project ${projectId}`,
    });
  } else {
    actions.push({
      client: 'workspace',
      action: 'preserve',
      path: agentsPath,
      detail: `workspace already anchored to ${projectId}`,
    });
  }
}

export function runSetupCommand(options: SetupCommandOptions = {}): SetupResult {
  const userHome = resolve(options.userHome ?? homedir());
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const includeHook = options.includeHook ?? true;
  const writeOut = options.writeOut;

  if (options.url !== undefined) {
    validateMcpUrl(options.url);
  }
  const resolvedToken = uninstall ? undefined : resolveAuthToken(options);

  const detectedClients = detectInstalledAgentClients(userHome);
  const targetClients: SupportedAgentClient[] = options.agents
    ? [...new Set(options.agents)]
    : detectedClients;

  // Pre-validate all JSON configs & markers before mutating any file.
  prevalidateTargets(userHome, targetClients, {
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
    ...(options.projectDir !== undefined ? { projectDir: options.projectDir } : {}),
    uninstall,
  });

  const actions: SetupActionRecord[] = [];
  const skillSourceDir = uninstall ? '' : resolveBundledSkillDir(options.skillSourceDir);

  const targetSet = new Set(targetClients);
  const cursorRemainsActive =
    !targetSet.has('cursor') && existsSync(join(userHome, '.cursor', 'rules', 'pharos.mdc'));
  const codexRemainsActive =
    !targetSet.has('codex') &&
    existsSync(join(userHome, '.codex', 'AGENTS.md')) &&
    readFileSync(join(userHome, '.codex', 'AGENTS.md'), 'utf8').includes(RULE_BEGIN);

  let sharedSkillHandled = false;
  for (const client of targetClients) {
    if (uninstall) {
      if (client === 'antigravity') {
        uninstallAntigravity(userHome, dryRun, actions);
      } else if (client === 'claude') {
        uninstallClaude(userHome, dryRun, actions);
      } else if (client === 'codex') {
        const shouldRemoveShared = !sharedSkillHandled && !cursorRemainsActive;
        uninstallCodex(userHome, dryRun, shouldRemoveShared, actions);
        if (shouldRemoveShared) sharedSkillHandled = true;
      } else if (client === 'cursor') {
        const shouldRemoveShared = !sharedSkillHandled && !codexRemainsActive;
        uninstallCursor(userHome, dryRun, shouldRemoveShared, actions);
        if (shouldRemoveShared) sharedSkillHandled = true;
      }
      continue;
    }

    if (client === 'antigravity') {
      setupAntigravity(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          includeHook,
          dryRun,
        },
        actions,
      );
    } else if (client === 'claude') {
      setupClaude(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          dryRun,
        },
        actions,
      );
    } else if (client === 'codex') {
      setupCodex(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          dryRun,
          skipSharedSkill: sharedSkillHandled,
        },
        actions,
      );
      sharedSkillHandled = true;
    } else if (client === 'cursor') {
      setupCursor(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          dryRun,
          skipSharedSkill: sharedSkillHandled,
        },
        actions,
      );
      sharedSkillHandled = true;
    }
  }

  if (options.projectId) {
    configureWorkspaceProjectAnchor(
      options.projectId,
      options.projectDir ?? process.cwd(),
      { dryRun, uninstall },
      actions,
    );
  }

  if (writeOut) {
    const modeLabel = uninstall ? 'Uninstall' : 'Setup';
    writeOut(`Pharos Agent ${modeLabel}${dryRun ? ' (dry run)' : ''}`);
    if (targetClients.length === 0 && !options.projectId) {
      writeOut(
        '  No supported agent clients detected (~/.gemini, ~/.claude, ~/.codex, ~/.cursor). Pass --agent <antigravity|claude|codex|cursor|all> to configure explicitly.',
      );
    } else {
      for (const rec of actions) {
        writeOut(`  [${rec.action}] (${rec.client}) ${rec.path} — ${rec.detail}`);
      }
      if (!dryRun && !uninstall && targetClients.length > 0) {
        writeOut('');
        writeOut('Restart running agent sessions to activate the new Pharos rules and skill.');
        writeOut(
          'Next: run `pnpm pharos` (or launch Pharos Desktop) and ask your agent to set up your first project.',
        );
      }
    }
  }

  return {
    detectedClients,
    targetClients,
    actions,
    dryRun,
    uninstall,
  };
}
