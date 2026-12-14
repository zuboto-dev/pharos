import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopbackHost } from './auth.js';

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
const MANAGED_HOOK_MARKER = '// pharos-managed-hook';
const CLAUDE_HOOK_FILENAME = 'pharos-session-orient.mjs';

export const PHAROS_AGENT_RULES = [
  '# Pharos Workspace Reporting Rules',
  '',
  'Pharos is the owner’s live project briefing room and decision board, connected through the 7-tool `pharos` MCP server (`list_projects`, `project_snapshot`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`).',
  '',
  '## Use Pharos Proactively (Default Workflow)',
  '- **Orient automatically at session start:** Once connected, do not wait for manual reminders. When starting substantive multi-step work (building features, running research or audits, drafting plans, resolving blockers, or reviewing project state), check any workspace `AGENTS.md` Pharos Project ID or call `list_projects` and `list_inbox` once to catch active tasks, owner answers, open requests, and addressed hand-offs.',
  '- **Keep progress live as work evolves:** Claim active tasks with `upsert_progress` (`claim: { agent }`), create or update stages/tasks when kicking off a new multi-step initiative, and mark completed milestones `done` with crisp `outcomes`.',
  '- **Deliver outcomes and choices in Pharos, not only chat:** Whenever you complete research, an audit, a plan, a scorecard, or a milestone recap, publish a calm visual brief (`publish_document`) and attach key artifacts (`attach_file`); whenever a trade-off awaits an owner choice, post an `ask_decision` card rather than burying questions in chat.',
  '- **Stay calm and signal-rich:** Skip Pharos writes for trivial one-off Q&A or single-line edits — reserve Pharos for meaningful work the owner wants to track, read, or decide.',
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

function buildSessionOrientHook(format: 'antigravity' | 'claude'): string {
  const emitSuccess =
    format === 'antigravity'
      ? `process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] }) + '\\n');`
      : `process.stdout.write(message + '\\n');`;
  const emitFallback =
    format === 'antigravity' ? `process.stdout.write('{}\\n');` : '';

  return `#!/usr/bin/env node
${MANAGED_HOOK_MARKER}
// Lightweight SessionStart hook: reminds connected agents to use Pharos proactively
// at the start of substantive work (never makes network calls or reads secrets).
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';

const MAX_STDIN_BYTES = 65536;
const MAX_AGENTS_MD_BYTES = 32768;
const PROJECT_ID_RE = /Pharos Project ID:\\*{0,2}\\s*\`?([A-Za-z0-9_-]{3,80})\`?/;

function detectWorkspaceProjectId(candidateDir) {
  if (typeof candidateDir !== 'string' || !candidateDir || candidateDir.includes('\\0')) {
    return null;
  }
  try {
    const dir = resolve(candidateDir);
    if (lstatSync(dir).isSymbolicLink()) return null;
    const agentsPath = join(dir, 'AGENTS.md');
    const st = lstatSync(agentsPath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const fd = openSync(agentsPath, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, MAX_AGENTS_MD_BYTES));
      const bytes = readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, bytes).toString('utf8');
      const match = text.match(PROJECT_ID_RE);
      return match ? match[1] : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

let raw = '';
let truncated = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  if (truncated) return;
  if (raw.length + chunk.length > MAX_STDIN_BYTES) {
    truncated = true;
    raw = '';
    return;
  }
  raw += chunk;
});
process.stdin.on('end', () => {
  try {
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const wsDir =
      (typeof payload?.cwd === 'string' && payload.cwd) ||
      (Array.isArray(payload?.workspacePaths) && typeof payload.workspacePaths[0] === 'string'
        ? payload.workspacePaths[0]
        : '') ||
      process.cwd();
    const projectId = detectWorkspaceProjectId(wsDir);
    const message = projectId
      ? '[Pharos] Pharos MCP is connected and anchored to workspace project "' +
        projectId +
        '". For substantive multi-step work, call pharos:project_snapshot and pharos:list_inbox once at session start, claim and update milestones via pharos:upsert_progress, publish visual briefs via pharos:publish_document, and surface owner choices via pharos:ask_decision (always use human-readable titles in replies, never raw IDs). Skip Pharos writes for trivial one-off Q&A.'
      : '[Pharos] Pharos MCP is connected. For substantive multi-step work, call pharos:list_projects and pharos:list_inbox once to map to the right project (or start one with pharos:upsert_progress), keep active milestones updated, publish owner-facing findings as visual briefs via pharos:publish_document, and surface owner choices via pharos:ask_decision (always use human-readable titles in replies, never raw IDs). Skip Pharos writes for trivial one-off Q&A.';
    ${emitSuccess}
  } catch {
    ${emitFallback}
  }
});
`;
}

const ANTIGRAVITY_SESSION_ORIENT_HOOK = buildSessionOrientHook('antigravity');
const CLAUDE_SESSION_ORIENT_HOOK = buildSessionOrientHook('claude');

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

export interface LocalAgentSetupSummary {
  detected: SupportedAgentClient[];
  configured: SupportedAgentClient[];
}

function readJsonMcpConfigured(filePath: string): boolean {
  try {
    if (!existsSync(filePath)) return false;
    if (lstatSync(filePath).isSymbolicLink()) return false;
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const servers = (parsed as { mcpServers?: unknown }).mcpServers;
    return Boolean(
      servers &&
        typeof servers === 'object' &&
        !Array.isArray(servers) &&
        Object.prototype.hasOwnProperty.call(servers, 'pharos'),
    );
  } catch {
    return false;
  }
}

function readCodexConfigured(filePath: string): boolean {
  try {
    if (!existsSync(filePath)) return false;
    if (lstatSync(filePath).isSymbolicLink()) return false;
    const raw = readFileSync(filePath, 'utf-8');
    return raw.includes(CODEX_MCP_BEGIN) || hasUnmanagedCodexPharosEntry(raw);
  } catch {
    return false;
  }
}

/**
 * Read-only inspection of locally installed agent clients and whether Pharos MCP is already
 * registered in their user config files. Never follows symlinks or throws on corrupt configs.
 */
export function inspectLocalAgentSetup(userHome: string = homedir()): LocalAgentSetupSummary {
  const detected = detectInstalledAgentClients(userHome);
  const configured: SupportedAgentClient[] = [];
  for (const client of detected) {
    if (
      client === 'antigravity' &&
      readJsonMcpConfigured(join(userHome, '.gemini', 'config', 'mcp_config.json'))
    ) {
      configured.push(client);
    } else if (client === 'claude' && readJsonMcpConfigured(join(userHome, '.claude.json'))) {
      configured.push(client);
    } else if (client === 'codex' && readCodexConfigured(join(userHome, '.codex', 'config.toml'))) {
      configured.push(client);
    } else if (client === 'cursor' && readJsonMcpConfigured(join(userHome, '.cursor', 'mcp.json'))) {
      configured.push(client);
    }
  }
  return { detected, configured };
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

function extractUrlOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function assertSafeCredentialUrl(rawUrl: string): void {
  const parsed = new URL(validateMcpUrl(rawUrl));
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `Refusing to configure credentials for non-loopback http:// URL "${rawUrl}". Use https:// for remote Pharos endpoints.`,
    );
  }
}

function assertNotSymlink(filePath: string, boundaryDir?: string): void {
  const absPath = resolve(filePath);
  if (boundaryDir) {
    const absBoundary = resolve(boundaryDir);
    const rel = relative(absBoundary, absPath);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      let cur = absBoundary;
      for (const part of rel.split(sep).filter(Boolean)) {
        cur = join(cur, part);
        try {
          const st = lstatSync(cur);
          if (st.isSymbolicLink()) {
            throw new Error(`Refusing to read or write symlinked path: ${cur}`);
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'ENOENT') break;
          throw err;
        }
      }
    }
  }

  try {
    const st = lstatSync(absPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to read or write symlinked config file: ${absPath}`);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') throw err;
  }
}

function pathExistsNoFollow(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return false;
    throw err;
  }
}

function readNonSymlinkTextFile(filePath: string, boundaryDir?: string): string {
  assertNotSymlink(filePath, boundaryDir);
  const st = lstatSync(filePath);
  if (!st.isFile()) {
    throw new Error(`Expected regular file at ${filePath}.`);
  }
  return readFileSync(filePath, 'utf8');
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

function safeParseJsonConfig(
  configPath: string,
  boundaryDir?: string,
): Record<string, unknown> {
  assertNotSymlink(configPath, boundaryDir);
  if (!pathExistsNoFollow(configPath)) return {};
  const raw = readNonSymlinkTextFile(configPath, boundaryDir).trim();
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

function ensureDir(dir: string, dryRun: boolean, boundaryDir?: string): void {
  assertNotSymlink(dir, boundaryDir);
  if (!dryRun) mkdirSync(dir, { recursive: true });
}

function enforceFileMode(filePath: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(filePath, mode);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // Only ignore filesystems that do not implement POSIX chmod; fail closed on EPERM/EACCES.
    if (code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS') return;
    throw err;
  }
}

function writeAtomicTextFile(
  path: string,
  content: string,
  dryRun: boolean,
  options?: { mode?: number; backupOnce?: boolean; boundaryDir?: string },
): void {
  // Always reject symlinked destinations (and symlinked ancestor dirs within boundaryDir).
  assertNotSymlink(path, options?.boundaryDir);
  if (dryRun) return;

  const targetPath = resolve(path);
  mkdirSync(dirname(targetPath), { recursive: true });
  assertNotSymlink(targetPath, options?.boundaryDir);

  const existed = pathExistsNoFollow(targetPath);
  if (existed) {
    const targetStat = lstatSync(targetPath);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      throw new Error(`Refusing to overwrite non-regular or symlinked file: ${targetPath}`);
    }
  }

  // Preserve tighter permissions from existing files (e.g. 0600 files holding other servers' secrets).
  let existingMode: number | undefined;
  if (existed && process.platform !== 'win32') {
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

  if (options?.backupOnce && existed) {
    const bakPath = `${targetPath}.pre-pharos.bak`;
    assertNotSymlink(bakPath, options?.boundaryDir);
    const existing = readFileSync(targetPath);
    try {
      writeFileSync(bakPath, existing, { flag: 'wx', mode: 0o600 });
      enforceFileMode(bakPath, 0o600);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'EEXIST') {
        // Keep existing non-symlink backup intact, ensure regular file, and tighten mode to 0600.
        assertNotSymlink(bakPath, options?.boundaryDir);
        const bakStat = lstatSync(bakPath);
        if (!bakStat.isFile()) {
          throw new Error(`Refusing to use non-regular backup file: ${bakPath}`);
        }
        enforceFileMode(bakPath, 0o600);
      } else {
        throw err;
      }
    }
  }

  const tmpPath = `${targetPath}.pharos-tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  try {
    // Create temp file exclusively with restrictive mode from the start (no symlink follow / 0644 window).
    writeFileSync(tmpPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      ...(effectiveMode !== undefined ? { mode: effectiveMode } : {}),
    });
    if (effectiveMode !== undefined) {
      enforceFileMode(tmpPath, effectiveMode);
    }
    assertNotSymlink(targetPath, options?.boundaryDir);
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (pathExistsNoFollow(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      /* ignore temp cleanup failure */
    }
    throw err;
  }
}

function isPharosManagedDir(dir: string, boundaryDir?: string): boolean {
  assertNotSymlink(dir, boundaryDir);
  const marker = join(dir, MANAGED_SKILL_MARKER);
  assertNotSymlink(marker, boundaryDir);
  if (!pathExistsNoFollow(marker)) return false;
  return lstatSync(marker).isFile();
}

function syncManagedSkillCopy(
  sourceDir: string,
  targetDir: string,
  client: SupportedAgentClient,
  dryRun: boolean,
  actions: SetupActionRecord[],
  boundaryDir?: string,
): void {
  assertNotSymlink(targetDir, boundaryDir);
  const existed = pathExistsNoFollow(targetDir);
  if (existed && !isPharosManagedDir(targetDir, boundaryDir)) {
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
    assertNotSymlink(dirname(targetDir), boundaryDir);
    mkdirSync(dirname(targetDir), { recursive: true });
    assertNotSymlink(targetDir, boundaryDir);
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
  boundaryDir?: string,
): void {
  assertNotSymlink(targetDir, boundaryDir);
  if (!pathExistsNoFollow(targetDir)) return;
  if (!isPharosManagedDir(targetDir, boundaryDir)) {
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail: `kept ${label} (not managed by pharos setup)`,
    });
    return;
  }
  if (!dryRun) {
    assertNotSymlink(targetDir, boundaryDir);
    rmSync(targetDir, { recursive: true, force: true });
  }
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
  boundaryDir?: string;
  url?: string;
  token?: string;
  includeHttpType: boolean;
  dryRun: boolean;
  actions: SetupActionRecord[];
}): void {
  const { client, configPath, boundaryDir, url, token, includeHttpType, dryRun, actions } = options;
  assertNotSymlink(configPath, boundaryDir);
  const existed = pathExistsNoFollow(configPath);
  const doc = safeParseJsonConfig(configPath, boundaryDir);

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

  if (token) {
    assertSafeCredentialUrl(targetUrl);
  }

  const existingOrigin =
    hasExisting && typeof existingEntry.url === 'string'
      ? extractUrlOrigin(existingEntry.url)
      : null;
  const targetOrigin = extractUrlOrigin(targetUrl);
  const sameOrigin = Boolean(existingOrigin && targetOrigin && existingOrigin === targetOrigin);

  const nextEntry: Record<string, unknown> = includeHttpType
    ? { type: 'http', url: targetUrl }
    : { url: targetUrl };

  const existingHeaders =
    typeof existingEntry.headers === 'object' &&
    existingEntry.headers !== null &&
    !Array.isArray(existingEntry.headers)
      ? (existingEntry.headers as Record<string, unknown>)
      : undefined;
  const existingHttpHeaders =
    typeof existingEntry.http_headers === 'object' &&
    existingEntry.http_headers !== null &&
    !Array.isArray(existingEntry.http_headers)
      ? (existingEntry.http_headers as Record<string, unknown>)
      : undefined;
  const existingBearerTokenEnvVar =
    typeof existingEntry.bearer_token_env_var === 'string' && existingEntry.bearer_token_env_var.trim()
      ? existingEntry.bearer_token_env_var
      : undefined;

  if (token) {
    if (sameOrigin && existingHeaders) {
      const preserved: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(existingHeaders)) {
        if (k.toLowerCase() !== 'authorization') preserved[k] = v;
      }
      nextEntry.headers = { ...preserved, Authorization: `Bearer ${token}` };
    } else {
      nextEntry.headers = { Authorization: `Bearer ${token}` };
    }
  } else if (sameOrigin) {
    // Preserve existing credentials only when the endpoint origin (protocol + host + port) is unchanged.
    if (existingHeaders) nextEntry.headers = existingHeaders;
    if (existingHttpHeaders) nextEntry.http_headers = existingHttpHeaders;
    if (existingBearerTokenEnvVar) nextEntry.bearer_token_env_var = existingBearerTokenEnvVar;
  }

  servers.pharos = nextEntry;
  doc.mcpServers = servers;

  const hasAuthHeader = Boolean(
    nextEntry.headers || nextEntry.http_headers || nextEntry.bearer_token_env_var,
  );
  if (hasAuthHeader) {
    assertSafeCredentialUrl(targetUrl);
  }
  writeAtomicTextFile(configPath, `${JSON.stringify(doc, null, 2)}\n`, dryRun, {
    mode: 0o600,
    backupOnce: existed,
    ...(boundaryDir !== undefined ? { boundaryDir } : {}),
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
  boundaryDir?: string;
  url?: string;
  token?: string;
  dryRun: boolean;
  actions: SetupActionRecord[];
}): void {
  const { configPath, boundaryDir, url, token, dryRun, actions } = options;
  assertNotSymlink(configPath, boundaryDir);
  const existed = pathExistsNoFollow(configPath);
  const existing = existed ? readNonSymlinkTextFile(configPath, boundaryDir) : '';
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

  // Extract existing url / Authorization / bearer_token_env_var inside our managed block
  let existingUrl = DEFAULT_MCP_URL;
  let existingAuth: string | undefined;
  let existingBearerTokenEnvVar: string | undefined;
  if (hasManagedBlock) {
    const start = existing.indexOf(CODEX_MCP_BEGIN);
    const end = existing.indexOf(CODEX_MCP_END);
    if (end > start) {
      const slice = existing.slice(start, end);
      const urlMatch = slice.match(/^\s*url\s*=\s*"([^"]+)"/m);
      if (urlMatch?.[1]) existingUrl = urlMatch[1];
      const authMatch = slice.match(/^\s*Authorization\s*=\s*"([^"]+)"/m);
      if (authMatch?.[1]) existingAuth = authMatch[1];
      const bearerEnvMatch = slice.match(/^\s*bearer_token_env_var\s*=\s*"([^"]+)"/m);
      if (bearerEnvMatch?.[1]) existingBearerTokenEnvVar = bearerEnvMatch[1];
    }
  }

  const targetUrl = url ? validateMcpUrl(url) : existingUrl;
  if (token) {
    assertSafeCredentialUrl(targetUrl);
  }

  const existingOrigin = hasManagedBlock ? extractUrlOrigin(existingUrl) : null;
  const targetOrigin = extractUrlOrigin(targetUrl);
  const sameOrigin = Boolean(existingOrigin && targetOrigin && existingOrigin === targetOrigin);

  // Only carry over prior credentials when updating within the exact same origin.
  const authValue = token ? `Bearer ${token}` : sameOrigin ? existingAuth : undefined;
  const bearerTokenEnvVar = token ? undefined : sameOrigin ? existingBearerTokenEnvVar : undefined;

  const lines = ['[mcp_servers.pharos]', `url = "${escapeTomlString(targetUrl)}"`];
  if (bearerTokenEnvVar) {
    lines.push(`bearer_token_env_var = "${escapeTomlString(bearerTokenEnvVar)}"`);
  }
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
  const hasAuth = Boolean(authValue || bearerTokenEnvVar);
  if (hasAuth) {
    assertSafeCredentialUrl(targetUrl);
  }
  if (merged.changed) {
    writeAtomicTextFile(configPath, merged.content, dryRun, {
      mode: 0o600,
      backupOnce: existed,
      ...(boundaryDir !== undefined ? { boundaryDir } : {}),
    });
    actions.push({
      client: 'codex',
      action: existed ? 'update' : 'create',
      path: configPath,
      detail: `[mcp_servers.pharos] -> ${targetUrl}${hasAuth ? ' (Bearer auth configured)' : ''}`,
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

function prevalidateJsonMcpCredTransport(
  doc: Record<string, unknown>,
  options: { url?: string; token?: string },
): void {
  const servers = doc.mcpServers as Record<string, Record<string, unknown>> | undefined;
  const entry = servers && typeof servers.pharos === 'object' && servers.pharos !== null ? servers.pharos : undefined;
  const existingUrl = typeof entry?.url === 'string' ? entry.url : DEFAULT_MCP_URL;
  const targetUrl = options.url ? validateMcpUrl(options.url) : existingUrl;
  if (options.token) {
    assertSafeCredentialUrl(targetUrl);
    return;
  }
  if (!options.url || !entry) return;
  const existingOrigin = typeof entry.url === 'string' ? extractUrlOrigin(entry.url) : null;
  const targetOrigin = extractUrlOrigin(targetUrl);
  const sameOrigin = Boolean(existingOrigin && targetOrigin && existingOrigin === targetOrigin);
  const hasExistingCreds = Boolean(
    (typeof entry.headers === 'object' && entry.headers !== null && !Array.isArray(entry.headers)) ||
      (typeof entry.http_headers === 'object' &&
        entry.http_headers !== null &&
        !Array.isArray(entry.http_headers)) ||
      (typeof entry.bearer_token_env_var === 'string' && entry.bearer_token_env_var.trim()),
  );
  if (sameOrigin && hasExistingCreds) {
    assertSafeCredentialUrl(targetUrl);
  }
}

function prevalidateTargets(
  userHome: string,
  targetClients: readonly SupportedAgentClient[],
  options: {
    projectId?: string;
    projectDir?: string;
    url?: string;
    token?: string;
    uninstall: boolean;
  },
): void {
  // Validate JSON configs, symlink safety, credential transport, and managed-marker integrity
  // up front so a broken or unsafe target never leaves earlier clients partially mutated.
  if (!options.uninstall) {
    for (const client of targetClients) {
      if (client === 'antigravity') {
        assertNotSymlink(
          join(userHome, '.gemini', 'config', 'plugins', 'pharos', 'skills', 'pharos-reporter'),
          userHome,
        );
        const mcpPath = join(userHome, '.gemini', 'config', 'mcp_config.json');
        const doc = safeParseJsonConfig(mcpPath, userHome);
        prevalidateJsonMcpCredTransport(doc, options);
      } else if (client === 'claude') {
        assertNotSymlink(join(userHome, '.claude', 'skills', 'pharos-reporter'), userHome);
        assertNotSymlink(join(userHome, '.claude', 'hooks'), userHome);
        assertNotSymlink(join(userHome, '.claude', 'hooks', CLAUDE_HOOK_FILENAME), userHome);
        const claudeJson = join(userHome, '.claude.json');
        const doc = safeParseJsonConfig(claudeJson, userHome);
        prevalidateJsonMcpCredTransport(doc, options);
        const claudeSettingsPath = join(userHome, '.claude', 'settings.json');
        const claudeSettings = safeParseJsonConfig(claudeSettingsPath, userHome);
        if (claudeSettings.hooks !== undefined) {
          if (
            typeof claudeSettings.hooks !== 'object' ||
            claudeSettings.hooks === null ||
            Array.isArray(claudeSettings.hooks)
          ) {
            throw new Error(`Invalid "hooks" field in ${claudeSettingsPath} (expected JSON object).`);
          }
          const sessionStart = (claudeSettings.hooks as Record<string, unknown>).SessionStart;
          if (sessionStart !== undefined && !Array.isArray(sessionStart)) {
            throw new Error(
              `Invalid "hooks.SessionStart" field in ${claudeSettingsPath} (expected JSON array).`,
            );
          }
        }
        const claudeMd = join(userHome, '.claude', 'CLAUDE.md');
        assertNotSymlink(claudeMd, userHome);
        if (pathExistsNoFollow(claudeMd)) {
          upsertManagedBlock(
            readNonSymlinkTextFile(claudeMd, userHome),
            RULE_BEGIN,
            RULE_END,
            PHAROS_AGENT_RULES,
            claudeMd,
          );
        }
      } else if (client === 'codex') {
        assertNotSymlink(join(userHome, '.agents', 'skills', 'pharos-reporter'), userHome);
        const agentsMd = join(userHome, '.codex', 'AGENTS.md');
        assertNotSymlink(agentsMd, userHome);
        if (pathExistsNoFollow(agentsMd)) {
          upsertManagedBlock(
            readNonSymlinkTextFile(agentsMd, userHome),
            RULE_BEGIN,
            RULE_END,
            PHAROS_AGENT_RULES,
            agentsMd,
          );
        }
        const tomlPath = join(userHome, '.codex', 'config.toml');
        assertNotSymlink(tomlPath, userHome);
        if (pathExistsNoFollow(tomlPath)) {
          const rawToml = readNonSymlinkTextFile(tomlPath, userHome);
          upsertManagedBlock(rawToml, CODEX_MCP_BEGIN, CODEX_MCP_END, '', tomlPath);
          if (rawToml.includes(CODEX_MCP_BEGIN)) {
            const start = rawToml.indexOf(CODEX_MCP_BEGIN);
            const end = rawToml.indexOf(CODEX_MCP_END);
            const slice = end > start ? rawToml.slice(start, end) : '';
            const existingUrl = slice.match(/^\s*url\s*=\s*"([^"]+)"/m)?.[1] ?? DEFAULT_MCP_URL;
            const targetUrl = options.url ? validateMcpUrl(options.url) : existingUrl;
            if (options.token) {
              assertSafeCredentialUrl(targetUrl);
            } else if (options.url) {
              const existingOrigin = extractUrlOrigin(existingUrl);
              const targetOrigin = extractUrlOrigin(targetUrl);
              const hasExistingCreds = Boolean(
                /^\s*Authorization\s*=\s*"[^"]+"/m.test(slice) ||
                  /^\s*bearer_token_env_var\s*=\s*"[^"]+"/m.test(slice),
              );
              if (existingOrigin && targetOrigin && existingOrigin === targetOrigin && hasExistingCreds) {
                assertSafeCredentialUrl(targetUrl);
              }
            }
          }
        }
      } else if (client === 'cursor') {
        assertNotSymlink(join(userHome, '.agents', 'skills', 'pharos-reporter'), userHome);
        const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
        assertNotSymlink(rulePath, userHome);
        const mcpPath = join(userHome, '.cursor', 'mcp.json');
        const doc = safeParseJsonConfig(mcpPath, userHome);
        prevalidateJsonMcpCredTransport(doc, options);
      }
    }
  } else {
    for (const client of targetClients) {
      if (client === 'antigravity') {
        assertNotSymlink(join(userHome, '.gemini', 'config', 'plugins', 'pharos'), userHome);
      } else if (client === 'claude') {
        assertNotSymlink(join(userHome, '.claude', 'skills', 'pharos-reporter'), userHome);
        assertNotSymlink(join(userHome, '.claude', 'hooks'), userHome);
        assertNotSymlink(join(userHome, '.claude', 'hooks', CLAUDE_HOOK_FILENAME), userHome);
        const claudeSettingsPath = join(userHome, '.claude', 'settings.json');
        const claudeSettings = safeParseJsonConfig(claudeSettingsPath, userHome);
        if (
          claudeSettings.hooks !== undefined &&
          (typeof claudeSettings.hooks !== 'object' ||
            claudeSettings.hooks === null ||
            Array.isArray(claudeSettings.hooks))
        ) {
          throw new Error(`Invalid "hooks" field in ${claudeSettingsPath} (expected JSON object).`);
        }
        if (
          claudeSettings.hooks &&
          (claudeSettings.hooks as Record<string, unknown>).SessionStart !== undefined &&
          !Array.isArray((claudeSettings.hooks as Record<string, unknown>).SessionStart)
        ) {
          throw new Error(
            `Invalid "hooks.SessionStart" field in ${claudeSettingsPath} (expected JSON array).`,
          );
        }
        const claudeMd = join(userHome, '.claude', 'CLAUDE.md');
        assertNotSymlink(claudeMd, userHome);
        if (pathExistsNoFollow(claudeMd)) {
          removeManagedBlock(
            readNonSymlinkTextFile(claudeMd, userHome),
            RULE_BEGIN,
            RULE_END,
            claudeMd,
          );
        }
      } else if (client === 'codex') {
        assertNotSymlink(join(userHome, '.agents', 'skills', 'pharos-reporter'), userHome);
        const agentsMd = join(userHome, '.codex', 'AGENTS.md');
        assertNotSymlink(agentsMd, userHome);
        if (pathExistsNoFollow(agentsMd)) {
          removeManagedBlock(
            readNonSymlinkTextFile(agentsMd, userHome),
            RULE_BEGIN,
            RULE_END,
            agentsMd,
          );
        }
      } else if (client === 'cursor') {
        assertNotSymlink(join(userHome, '.cursor', 'rules', 'pharos.mdc'), userHome);
        assertNotSymlink(join(userHome, '.agents', 'skills', 'pharos-reporter'), userHome);
      }
    }
  }

  if (options.projectId) {
    const projectDir = resolve(options.projectDir ?? process.cwd());
    const agentsPath = join(projectDir, 'AGENTS.md');
    assertNotSymlink(agentsPath, projectDir);
    if (pathExistsNoFollow(agentsPath)) {
      const raw = readNonSymlinkTextFile(agentsPath, projectDir);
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

  ensureDir(pluginDir, opts.dryRun, userHome);
  writeAtomicTextFile(
    join(pluginDir, MANAGED_SKILL_MARKER),
    'Managed by `pharos setup`. Delete this file if you customize this plugin manually.\n',
    opts.dryRun,
    { boundaryDir: userHome },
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
    { boundaryDir: userHome },
  );
  actions.push({
    client: 'antigravity',
    action: pluginExisted ? 'update' : 'create',
    path: join(pluginDir, 'plugin.json'),
    detail: 'Antigravity global Pharos plugin manifest',
  });

  writeAtomicTextFile(join(pluginDir, 'rules', 'AGENTS.md'), `${PHAROS_AGENT_RULES}\n`, opts.dryRun, {
    boundaryDir: userHome,
  });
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
    userHome,
  );

  const hooksJsonPath = join(pluginDir, 'hooks.json');
  const sessionHookPath = join(pluginDir, 'hooks', 'session-orient.mjs');
  const hookScriptPath = join(pluginDir, 'hooks', 'report-nudge.mjs');
  if (opts.includeHook) {
    writeAtomicTextFile(sessionHookPath, ANTIGRAVITY_SESSION_ORIENT_HOOK, opts.dryRun, {
      mode: 0o755,
      boundaryDir: userHome,
    });
    writeAtomicTextFile(hookScriptPath, ANTIGRAVITY_REPORT_NUDGE_HOOK, opts.dryRun, {
      mode: 0o755,
      boundaryDir: userHome,
    });
    writeAtomicTextFile(
      hooksJsonPath,
      `${JSON.stringify(
        {
          'pharos-session-orient': {
            SessionStart: [
              {
                type: 'command',
                command: 'node ./hooks/session-orient.mjs',
                timeout: 5,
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
        },
        null,
        2,
      )}\n`,
      opts.dryRun,
      { boundaryDir: userHome },
    );
    actions.push({
      client: 'antigravity',
      action: pluginExisted ? 'update' : 'create',
      path: hooksJsonPath,
      detail: 'SessionStart orientation and PostToolUse report-nudge hooks',
    });
  } else if (
    existsSync(hooksJsonPath) ||
    existsSync(hookScriptPath) ||
    existsSync(sessionHookPath)
  ) {
    if (!opts.dryRun) {
      rmSync(hooksJsonPath, { force: true });
      rmSync(join(pluginDir, 'hooks'), { recursive: true, force: true });
    }
    actions.push({
      client: 'antigravity',
      action: 'remove',
      path: hooksJsonPath,
      detail: 'removed Pharos hooks (--no-hook)',
    });
  }

  upsertMcpJsonConfig({
    client: 'antigravity',
    configPath: join(configDir, 'mcp_config.json'),
    boundaryDir: userHome,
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
  assertNotSymlink(pluginDir, userHome);
  if (pathExistsNoFollow(pluginDir)) {
    if (!isPharosManagedDir(pluginDir, userHome)) {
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

function isPharosClaudeHookItem(item: unknown): boolean {
  return (
    Boolean(item && typeof item === 'object' && !Array.isArray(item)) &&
    typeof (item as { command?: unknown }).command === 'string' &&
    (item as { command: string }).command.includes(CLAUDE_HOOK_FILENAME)
  );
}

/**
 * Strips ONLY Pharos-managed hook items from a Claude Code SessionStart array while preserving
 * any unrelated user-authored groups and sibling hooks inside shared groups.
 */
function stripPharosClaudeSessionHooks(entries: readonly unknown[]): {
  entries: unknown[];
  removed: boolean;
} {
  let removed = false;
  const out: unknown[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      out.push(entry);
      continue;
    }
    const hooks = (entry as { hooks?: unknown }).hooks;
    if (!Array.isArray(hooks)) {
      out.push(entry);
      continue;
    }
    const keptHooks = hooks.filter((h) => !isPharosClaudeHookItem(h));
    if (keptHooks.length !== hooks.length) {
      removed = true;
      if (keptHooks.length > 0) {
        out.push({ ...(entry as Record<string, unknown>), hooks: keptHooks });
      }
      continue;
    }
    out.push(entry);
  }
  return { entries: out, removed };
}

function syncClaudeSessionHook(
  userHome: string,
  opts: { includeHook: boolean; dryRun: boolean; uninstall?: boolean },
  actions: SetupActionRecord[],
): void {
  const hooksDir = join(userHome, '.claude', 'hooks');
  const hookScriptPath = join(hooksDir, CLAUDE_HOOK_FILENAME);
  const settingsPath = join(userHome, '.claude', 'settings.json');
  assertNotSymlink(hooksDir, userHome);
  assertNotSymlink(hookScriptPath, userHome);
  assertNotSymlink(settingsPath, userHome);

  if (opts.includeHook && !opts.uninstall) {
    const scriptExisted = pathExistsNoFollow(hookScriptPath);
    if (scriptExisted) {
      const existingScript = readNonSymlinkTextFile(hookScriptPath, userHome);
      if (!existingScript.includes(MANAGED_HOOK_MARKER)) {
        actions.push({
          client: 'claude',
          action: 'preserve',
          path: hookScriptPath,
          detail: 'kept user-customized Claude SessionStart hook (no managed marker)',
        });
      } else if (existingScript !== CLAUDE_SESSION_ORIENT_HOOK) {
        writeAtomicTextFile(hookScriptPath, CLAUDE_SESSION_ORIENT_HOOK, opts.dryRun, {
          mode: 0o755,
          boundaryDir: userHome,
        });
        actions.push({
          client: 'claude',
          action: 'update',
          path: hookScriptPath,
          detail: 'updated Claude Code SessionStart orientation hook',
        });
      } else {
        actions.push({
          client: 'claude',
          action: 'preserve',
          path: hookScriptPath,
          detail: 'Claude Code SessionStart hook already up to date',
        });
      }
    } else {
      writeAtomicTextFile(hookScriptPath, CLAUDE_SESSION_ORIENT_HOOK, opts.dryRun, {
        mode: 0o755,
        boundaryDir: userHome,
      });
      actions.push({
        client: 'claude',
        action: 'create',
        path: hookScriptPath,
        detail: 'lightweight SessionStart hook to orient Claude Code toward Pharos',
      });
    }

    const settingsExisted = pathExistsNoFollow(settingsPath);
    const settingsDoc = safeParseJsonConfig(settingsPath, userHome);
    const hooksObj =
      settingsDoc.hooks && typeof settingsDoc.hooks === 'object' && !Array.isArray(settingsDoc.hooks)
        ? { ...(settingsDoc.hooks as Record<string, unknown>) }
        : {};
    const existingList = Array.isArray(hooksObj.SessionStart) ? [...hooksObj.SessionStart] : [];
    const desiredEntry = {
      matcher: 'startup',
      hooks: [
        {
          type: 'command',
          command: `node ${JSON.stringify(hookScriptPath)}`,
          timeout: 5,
        },
      ],
    };
    const filtered = stripPharosClaudeSessionHooks(existingList).entries;
    const nextList = [...filtered, desiredEntry];
    const nextSettings = {
      ...settingsDoc,
      hooks: {
        ...hooksObj,
        SessionStart: nextList,
      },
    };
    const nextSerialized = `${JSON.stringify(nextSettings, null, 2)}\n`;
    const existingRaw = settingsExisted ? readNonSymlinkTextFile(settingsPath, userHome) : '';
    const alreadyMatches =
      existingList.length === nextList.length &&
      existingList.some((e) => JSON.stringify(e) === JSON.stringify(desiredEntry));
    if (alreadyMatches) {
      actions.push({
        client: 'claude',
        action: 'preserve',
        path: settingsPath,
        detail: 'Claude Code SessionStart hook entry already registered',
      });
    } else if (existingRaw !== nextSerialized) {
      writeAtomicTextFile(settingsPath, nextSerialized, opts.dryRun, {
        backupOnce: settingsExisted,
        boundaryDir: userHome,
      });
      actions.push({
        client: 'claude',
        action: settingsExisted ? 'update' : 'create',
        path: settingsPath,
        detail: 'registered Pharos SessionStart hook (other settings preserved)',
      });
    }
    return;
  }

  // Remove managed Claude hook script & settings entry (--no-hook or --uninstall)
  if (pathExistsNoFollow(hookScriptPath)) {
    const existingScript = readNonSymlinkTextFile(hookScriptPath, userHome);
    if (!existingScript.includes(MANAGED_HOOK_MARKER)) {
      actions.push({
        client: 'claude',
        action: 'preserve',
        path: hookScriptPath,
        detail: 'kept user-customized Claude SessionStart hook (no managed marker)',
      });
    } else {
      if (!opts.dryRun) rmSync(hookScriptPath, { force: true });
      actions.push({
        client: 'claude',
        action: 'remove',
        path: hookScriptPath,
        detail: opts.uninstall
          ? 'removed Claude Code Pharos SessionStart hook'
          : 'removed Claude Code Pharos SessionStart hook (--no-hook)',
      });
    }
  }

  if (pathExistsNoFollow(settingsPath)) {
    const settingsDoc = safeParseJsonConfig(settingsPath, userHome);
    const hooksObj =
      settingsDoc.hooks && typeof settingsDoc.hooks === 'object' && !Array.isArray(settingsDoc.hooks)
        ? { ...(settingsDoc.hooks as Record<string, unknown>) }
        : null;
    if (hooksObj && Array.isArray(hooksObj.SessionStart)) {
      const stripped = stripPharosClaudeSessionHooks(hooksObj.SessionStart);
      if (stripped.removed) {
        if (stripped.entries.length > 0) {
          hooksObj.SessionStart = stripped.entries;
        } else {
          delete hooksObj.SessionStart;
        }
        const nextSettings = { ...settingsDoc };
        if (Object.keys(hooksObj).length > 0) {
          nextSettings.hooks = hooksObj;
        } else {
          delete nextSettings.hooks;
        }
        writeAtomicTextFile(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`, opts.dryRun, {
          boundaryDir: userHome,
        });
        actions.push({
          client: 'claude',
          action: 'remove',
          path: settingsPath,
          detail: 'removed Pharos SessionStart hook entry (other settings preserved)',
        });
      }
    }
  }
}

function setupClaude(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; includeHook: boolean; dryRun: boolean },
  actions: SetupActionRecord[],
): void {
  syncManagedSkillCopy(
    skillSourceDir,
    join(userHome, '.claude', 'skills', 'pharos-reporter'),
    'claude',
    opts.dryRun,
    actions,
    userHome,
  );

  const claudeMdPath = join(userHome, '.claude', 'CLAUDE.md');
  assertNotSymlink(claudeMdPath, userHome);
  const existed = pathExistsNoFollow(claudeMdPath);
  const existing = existed ? readNonSymlinkTextFile(claudeMdPath, userHome) : '';
  const merged = upsertManagedBlock(existing, RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, claudeMdPath);
  if (merged.changed) {
    writeAtomicTextFile(claudeMdPath, merged.content, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: userHome,
    });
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

  syncClaudeSessionHook(
    userHome,
    { includeHook: opts.includeHook, dryRun: opts.dryRun },
    actions,
  );

  upsertMcpJsonConfig({
    client: 'claude',
    configPath: join(userHome, '.claude.json'),
    boundaryDir: userHome,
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
    userHome,
  );
  syncClaudeSessionHook(userHome, { includeHook: false, dryRun, uninstall: true }, actions);
  const claudeMdPath = join(userHome, '.claude', 'CLAUDE.md');
  assertNotSymlink(claudeMdPath, userHome);
  if (pathExistsNoFollow(claudeMdPath)) {
    const res = removeManagedBlock(
      readNonSymlinkTextFile(claudeMdPath, userHome),
      RULE_BEGIN,
      RULE_END,
      claudeMdPath,
    );
    if (res.removed) {
      writeAtomicTextFile(claudeMdPath, res.content, dryRun, { boundaryDir: userHome });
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
      userHome,
    );
  }

  const agentsMdPath = join(userHome, '.codex', 'AGENTS.md');
  assertNotSymlink(agentsMdPath, userHome);
  const existed = pathExistsNoFollow(agentsMdPath);
  const existing = existed ? readNonSymlinkTextFile(agentsMdPath, userHome) : '';
  const merged = upsertManagedBlock(existing, RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, agentsMdPath);
  if (merged.changed) {
    writeAtomicTextFile(agentsMdPath, merged.content, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: userHome,
    });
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
    boundaryDir: userHome,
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
  assertNotSymlink(agentsMdPath, userHome);
  if (pathExistsNoFollow(agentsMdPath)) {
    const res = removeManagedBlock(
      readNonSymlinkTextFile(agentsMdPath, userHome),
      RULE_BEGIN,
      RULE_END,
      agentsMdPath,
    );
    if (res.removed) {
      writeAtomicTextFile(agentsMdPath, res.content, dryRun, { boundaryDir: userHome });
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
      userHome,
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
  assertNotSymlink(rulePath, userHome);
  const existed = pathExistsNoFollow(rulePath);
  const mdc = [
    '---',
    'description: Report deliverables, progress, visual briefs, and owner decisions to Pharos via MCP',
    'alwaysApply: true',
    '---',
    '',
    PHAROS_AGENT_RULES,
    '',
  ].join('\n');
  const existingRule = existed ? readNonSymlinkTextFile(rulePath, userHome) : '';
  if (existingRule !== mdc) {
    writeAtomicTextFile(rulePath, mdc, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: userHome,
    });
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
      userHome,
    );
  }

  upsertMcpJsonConfig({
    client: 'cursor',
    configPath: join(userHome, '.cursor', 'mcp.json'),
    boundaryDir: userHome,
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
  assertNotSymlink(rulePath, userHome);
  if (pathExistsNoFollow(rulePath)) {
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
      userHome,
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
  const resolvedProjectDir = resolve(projectDir);
  const agentsPath = join(resolvedProjectDir, 'AGENTS.md');
  assertNotSymlink(agentsPath, resolvedProjectDir);
  const existed = pathExistsNoFollow(agentsPath);
  const existing = existed ? readNonSymlinkTextFile(agentsPath, resolvedProjectDir) : '';

  if (opts.uninstall) {
    const res = removeManagedBlock(existing, PROJECT_BEGIN, PROJECT_END, agentsPath);
    if (res.removed) {
      writeAtomicTextFile(agentsPath, res.content, opts.dryRun, {
        boundaryDir: resolvedProjectDir,
      });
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
    `- At the start of substantive work in this workspace, proactively call \`project_snapshot\` (\`${projectId}\`) and \`list_inbox\` to check active tasks, owner answers, and open requests.`,
    `- Report progress, attached deliverables, visual briefs, and owner decisions for this workspace to Pharos project \`${projectId}\` (or create subprojects with \`parentProjectId: "${projectId}"\`) using the \`pharos\` MCP tools — always use human-readable titles in replies to the owner, never raw IDs.`,
  ].join('\n');

  const merged = upsertManagedBlock(existing, PROJECT_BEGIN, PROJECT_END, blockBody, agentsPath);
  if (merged.changed) {
    writeAtomicTextFile(agentsPath, merged.content, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: resolvedProjectDir,
    });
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
  if (resolvedToken && options.url !== undefined) {
    assertSafeCredentialUrl(options.url);
  }

  const detectedClients = detectInstalledAgentClients(userHome);
  const targetClients: SupportedAgentClient[] = options.agents
    ? [...new Set(options.agents)]
    : detectedClients;

  // Pre-validate all JSON configs, symlinks, credential transport & markers before mutating any file.
  prevalidateTargets(userHome, targetClients, {
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
    ...(options.projectDir !== undefined ? { projectDir: options.projectDir } : {}),
    ...(options.url !== undefined ? { url: options.url } : {}),
    ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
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
          includeHook,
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
