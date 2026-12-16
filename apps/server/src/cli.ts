#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  DocumentKindSchema,
  formatReportValidationError,
  MAX_REPORT_HTML_BYTES,
  prepareReportForDisplay,
  validateAndLintReport,
  type DocumentKind,
  type FrictionSummary,
  type ReportVideoSuggestion,
  type VisualReportLintResult,
} from '@pharos/schema';
import { PharosStore } from './db.js';
import {
  inspectFrictionDbReadOnly,
  withReadOnlySqliteNoSideFiles,
} from './friction-ledger.js';
import { readServerPackageVersion } from './http.js';
import { runImpulseCli } from './impulse.js';
import { startPharosServer } from './index.js';
import { startPharosMcpStdio } from './mcp-stdio.js';
import { formatBytes, isDirectExecution, resolvePharosPaths } from './paths.js';
import {
  runSetupCommand,
  SUPPORTED_AGENT_CLIENTS,
  type SupportedAgentClient,
} from './setup.js';

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export type ParsedCliCommand =
  | {
      command: 'start';
      port?: number;
      host?: string;
      homeDir?: string;
      seed?: boolean;
    }
  | { command: 'mcp'; homeDir?: string }
  | { command: 'status'; homeDir?: string }
  | { command: 'backup'; homeDir?: string }
  | { command: 'backups'; homeDir?: string }
  | { command: 'restore'; file: string; homeDir?: string }
  | {
      command: 'check';
      file: string;
      takeaway?: string;
      kind?: DocumentKind;
      strict?: boolean;
      json?: boolean;
    }
  | {
      command: 'setup';
      agents?: SupportedAgentClient[];
      url?: string;
      token?: string;
      tokenEnv?: string;
      projectId?: string;
      projectDir?: string;
      includeHook?: boolean;
      dryRun?: boolean;
      uninstall?: boolean;
    }
  | { command: 'impulse'; args: string[] }
  | { command: 'help' }
  | { command: 'version' };

export interface PharosStatusInfo {
  homeDir: string;
  dbPath: string;
  filesDir: string;
  backupsDir: string;
  dbExists: boolean;
  dbSizeBytes: number;
  projects: number;
  documents: number;
  items: number;
  files: number;
  backups: number;
  latestBackup: string | null;
  friction: FrictionSummary | null;
  frictionError?: string | null;
}

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const KNOWN_COMMANDS = new Set([
  'start',
  'mcp',
  'setup',
  'impulse',
  'check',
  'status',
  'backup',
  'backups',
  'restore',
  'help',
  'version',
]);

function parsePortValue(raw: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new CliUsageError(
      `Invalid --port value "${raw}": expected an integer between 0 and 65535.`,
    );
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new CliUsageError(
      `Invalid --port value "${raw}": expected an integer between 0 and 65535.`,
    );
  }
  return parsed;
}

function readRequiredOptionValue(
  argv: readonly string[],
  index: number,
  flag: string,
  inlineValue: string | undefined,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (!inlineValue.trim()) {
      throw new CliUsageError(`Missing value for ${flag}.`);
    }
    return { value: inlineValue, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || !next.trim() || next.startsWith('-')) {
    throw new CliUsageError(`Missing value for ${flag}.`);
  }
  return { value: next, nextIndex: index + 1 };
}

type CliSubcommand = 'start' | 'mcp' | 'setup' | 'check' | 'status' | 'backup' | 'backups' | 'restore';

function parseAgentList(raw: string): SupportedAgentClient[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new CliUsageError(
      `Invalid --agent value "${raw}": expected one or more of ${SUPPORTED_AGENT_CLIENTS.join(', ')}, or "all".`,
    );
  }
  const out: SupportedAgentClient[] = [];
  for (const part of parts) {
    if (part === 'all') {
      out.push(...SUPPORTED_AGENT_CLIENTS);
      continue;
    }
    if ((SUPPORTED_AGENT_CLIENTS as readonly string[]).includes(part)) {
      out.push(part as SupportedAgentClient);
      continue;
    }
    throw new CliUsageError(
      `Unknown agent "${part}". Supported: ${SUPPORTED_AGENT_CLIENTS.join(', ')}, all.`,
    );
  }
  return [...new Set(out)];
}

/**
 * Pure, dependency-free CLI argument parser for the `pharos` executable.
 * Defaults to `start` when invoked with no subcommand (e.g. `pharos` or `pharos --port 4311`).
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliCommand {
  if (argv.length === 0) {
    return { command: 'start' };
  }

  let command: CliSubcommand = 'start';
  let startIndex = 0;
  const first = argv[0]!;

  if (first === '--help' || first === '-h' || first === 'help') {
    return { command: 'help' };
  }
  if (first === '--version' || first === '-v' || first === '-V' || first === 'version') {
    return { command: 'version' };
  }
  if (first === 'impulse') {
    return { command: 'impulse', args: argv.slice(1) };
  }

  if (!first.startsWith('-')) {
    if (!KNOWN_COMMANDS.has(first)) {
      throw new CliUsageError(`Unknown command "${first}". Run "pharos --help" for usage.`);
    }
    command = first as CliSubcommand;
    startIndex = 1;
  }

  let port: number | undefined;
  let host: string | undefined;
  let homeDir: string | undefined;
  let seed: boolean | undefined;
  let agents: SupportedAgentClient[] | undefined;
  let url: string | undefined;
  let authToken: string | undefined;
  let tokenEnv: string | undefined;
  let projectId: string | undefined;
  let projectDir: string | undefined;
  let includeHook: boolean | undefined;
  let dryRun: boolean | undefined;
  let uninstall: boolean | undefined;
  let takeaway: string | undefined;
  let kind: DocumentKind | undefined;
  let strict: boolean | undefined;
  let jsonOutput: boolean | undefined;
  const positionals: string[] = [];
  let endOfOptions = false;

  for (let i = startIndex; i < argv.length; i++) {
    const token = argv[i]!;
    if (!endOfOptions && token === '--') {
      endOfOptions = true;
      continue;
    }

    if (!endOfOptions && token.startsWith('-')) {
      const eqIdx = token.indexOf('=');
      const flag = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
      const inlineValue = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

      if (flag === '--help' || flag === '-h') {
        return { command: 'help' };
      }
      if (flag === '--version' || flag === '-v' || flag === '-V') {
        return { command: 'version' };
      }
      if (flag === '--home') {
        if (command === 'setup' || command === 'check') {
          throw new CliUsageError(`Option "--home" is not supported for the "${command}" command.`);
        }
        const res = readRequiredOptionValue(argv, i, '--home', inlineValue);
        homeDir = res.value;
        i = res.nextIndex;
        continue;
      }
      if (flag === '--takeaway') {
        if (command !== 'check') {
          throw new CliUsageError('Option "--takeaway" is only supported for the "check" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--takeaway', inlineValue);
        takeaway = res.value;
        i = res.nextIndex;
        continue;
      }
      if (flag === '--kind') {
        if (command !== 'check') {
          throw new CliUsageError('Option "--kind" is only supported for the "check" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--kind', inlineValue);
        const parsedKind = DocumentKindSchema.safeParse(res.value.trim());
        if (!parsedKind.success) {
          throw new CliUsageError(
            `Invalid --kind value "${res.value}": expected one of ${DocumentKindSchema.options.join(', ')}.`,
          );
        }
        kind = parsedKind.data;
        i = res.nextIndex;
        continue;
      }
      if (flag === '--strict') {
        if (command !== 'check') {
          throw new CliUsageError('Option "--strict" is only supported for the "check" command.');
        }
        if (inlineValue !== undefined) {
          throw new CliUsageError('Option "--strict" does not take a value.');
        }
        strict = true;
        continue;
      }
      if (flag === '--json') {
        if (command !== 'check') {
          throw new CliUsageError('Option "--json" is only supported for the "check" command.');
        }
        if (inlineValue !== undefined) {
          throw new CliUsageError('Option "--json" does not take a value.');
        }
        jsonOutput = true;
        continue;
      }
      if (flag === '--agent') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--agent" is only supported for the "setup" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--agent', inlineValue);
        agents = parseAgentList(res.value);
        i = res.nextIndex;
        continue;
      }
      if (flag === '--url') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--url" is only supported for the "setup" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--url', inlineValue);
        url = res.value.trim();
        i = res.nextIndex;
        continue;
      }
      if (flag === '--token') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--token" is only supported for the "setup" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--token', inlineValue);
        authToken = res.value.trim();
        i = res.nextIndex;
        continue;
      }
      if (flag === '--token-env') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--token-env" is only supported for the "setup" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--token-env', inlineValue);
        tokenEnv = res.value.trim();
        i = res.nextIndex;
        continue;
      }
      if (flag === '--project') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--project" is only supported for the "setup" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--project', inlineValue);
        projectId = res.value.trim();
        i = res.nextIndex;
        continue;
      }
      if (flag === '--dir') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--dir" is only supported for the "setup" command.');
        }
        const res = readRequiredOptionValue(argv, i, '--dir', inlineValue);
        projectDir = res.value.trim();
        i = res.nextIndex;
        continue;
      }
      if (flag === '--no-hook') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--no-hook" is only supported for the "setup" command.');
        }
        if (inlineValue !== undefined) {
          throw new CliUsageError('Option "--no-hook" does not take a value.');
        }
        includeHook = false;
        continue;
      }
      if (flag === '--dry-run') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--dry-run" is only supported for the "setup" command.');
        }
        if (inlineValue !== undefined) {
          throw new CliUsageError('Option "--dry-run" does not take a value.');
        }
        dryRun = true;
        continue;
      }
      if (flag === '--uninstall') {
        if (command !== 'setup') {
          throw new CliUsageError('Option "--uninstall" is only supported for the "setup" command.');
        }
        if (inlineValue !== undefined) {
          throw new CliUsageError('Option "--uninstall" does not take a value.');
        }
        uninstall = true;
        continue;
      }
      if (flag === '--port' || flag === '-p') {
        if (command !== 'start') {
          throw new CliUsageError(`Option "${flag}" is only supported for the "start" command.`);
        }
        const res = readRequiredOptionValue(argv, i, flag, inlineValue);
        port = parsePortValue(res.value);
        i = res.nextIndex;
        continue;
      }
      if (flag === '--host' || flag === '-H') {
        if (command !== 'start') {
          throw new CliUsageError(`Option "${flag}" is only supported for the "start" command.`);
        }
        const res = readRequiredOptionValue(argv, i, flag, inlineValue);
        host = res.value.trim();
        i = res.nextIndex;
        continue;
      }
      if (flag === '--no-seed') {
        if (command !== 'start') {
          throw new CliUsageError('Option "--no-seed" is only supported for the "start" command.');
        }
        if (inlineValue !== undefined) {
          throw new CliUsageError('Option "--no-seed" does not take a value.');
        }
        seed = false;
        continue;
      }

      throw new CliUsageError(`Unknown option "${flag}". Run "pharos --help" for usage.`);
    }

    positionals.push(token);
  }

  if (command === 'restore') {
    if (positionals.length === 0) {
      throw new CliUsageError(
        'Missing backup file path. Usage: pharos restore <file> [--home <dir>]',
      );
    }
    if (positionals.length > 1) {
      throw new CliUsageError(
        `Unexpected argument "${positionals[1]!}". Usage: pharos restore <file> [--home <dir>]`,
      );
    }
    return {
      command: 'restore',
      file: positionals[0]!,
      ...(homeDir !== undefined ? { homeDir } : {}),
    };
  }

  if (command === 'check') {
    if (positionals.length === 0) {
      throw new CliUsageError(
        'Missing report HTML file path. Usage: pharos check <report.html> [--takeaway <text>] [--kind <kind>] [--strict] [--json]',
      );
    }
    if (positionals.length > 1) {
      throw new CliUsageError(
        `Unexpected argument "${positionals[1]!}". Usage: pharos check <report.html> [--takeaway <text>] [--kind <kind>] [--strict] [--json]`,
      );
    }
    return {
      command: 'check',
      file: positionals[0]!,
      ...(takeaway !== undefined ? { takeaway } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(strict !== undefined ? { strict } : {}),
      ...(jsonOutput !== undefined ? { json: jsonOutput } : {}),
    };
  }

  if (positionals.length > 0) {
    throw new CliUsageError(
      `Unexpected argument "${positionals[0]!}" for "${command}". Run "pharos --help" for usage.`,
    );
  }

  if (command === 'setup') {
    if (projectDir !== undefined && projectId === undefined) {
      throw new CliUsageError('Option "--dir" requires "--project <projectId>".');
    }
    return {
      command: 'setup',
      ...(agents !== undefined ? { agents } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(authToken !== undefined ? { token: authToken } : {}),
      ...(tokenEnv !== undefined ? { tokenEnv } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(projectDir !== undefined ? { projectDir } : {}),
      ...(includeHook !== undefined ? { includeHook } : {}),
      ...(dryRun !== undefined ? { dryRun } : {}),
      ...(uninstall !== undefined ? { uninstall } : {}),
    };
  }

  if (command === 'start') {
    return {
      command: 'start',
      ...(port !== undefined ? { port } : {}),
      ...(host !== undefined ? { host } : {}),
      ...(homeDir !== undefined ? { homeDir } : {}),
      ...(seed !== undefined ? { seed } : {}),
    };
  }

  return {
    command,
    ...(homeDir !== undefined ? { homeDir } : {}),
  };
}

export function formatCliHelp(version = readServerPackageVersion()): string {
  return [
    `Pharos v${version} — Local-first progress board, visual reports, and 7-tool MCP server`,
    '',
    'Usage:',
    '  pharos [start] [options]        Start the local web viewer, API, SSE, and /mcp server',
    '  pharos setup [options]          Install Pharos rules, pharos-reporter skill & MCP config for AI agents',
    '  pharos check <report.html>      Validate report HTML, diagrams, charts, Swiss quality lint & video bar (no DB)',
    '  pharos impulse <cmd> [args]     Run live Impulse video CLI (status, sync-skill, embed, formats, build, ...)',
    '  pharos mcp [--home <dir>]       Start the 7-tool stdio MCP server (for Claude Desktop & IDEs)',
    '  pharos status [--home <dir>]    Show workspace paths, database size, and counts',
    '  pharos backup [--home <dir>]    Create a safe SQLite snapshot via VACUUM INTO',
    '  pharos backups [--home <dir>]   List available local snapshots',
    '  pharos restore <file> [opts]    Restore pharos.db from a snapshot (saves a safety copy first)',
    '',
    'Options:',
    '  -p, --port <n>                  HTTP port for `start` (default: PHAROS_PORT or 4310)',
    '  -H, --host <addr>               Bind address for `start` (default: PHAROS_HOST or 127.0.0.1)',
    '      --home <dir>                Workspace directory (default: PHAROS_HOME or ~/.pharos-v2)',
    '      --no-seed                   Do not seed starter example projects into an empty database',
    '      --agent <list>              For `setup`: antigravity, claude, codex, cursor, or all',
    '      --url <url>                 For `setup`: MCP HTTP endpoint URL (preserves existing if omitted)',
    '      --token-env <var>           For `setup`: read Bearer token from env var (recommended over --token)',
    '      --token <secret>            For `setup`: optional Bearer token header (never printed)',
    '      --project <id>              For `setup`: anchor a workspace AGENTS.md to a Pharos project ID',
    '      --dir <path>                For `setup`: workspace directory for --project (default: cwd)',
    '      --no-hook                   For `setup`: skip Antigravity and Claude Code proactive hooks',
    '      --dry-run                   For `setup`: print planned changes without modifying files',
    '      --uninstall                 For `setup`: remove Pharos-managed rules, skills, and plugins',
    '      --takeaway <text>           For `check`: validate the planned takeaway alongside report HTML',
    '      --kind <kind>               For `check`: report kind (report, brief, checklist, reference, board)',
    '      --strict                    For `check`: exit 1 when any quality lint warnings are reported',
    '      --json                      For `check`: emit compact structured JSON report on stdout',
    '  -v, --version                   Print the Pharos version',
    '  -h, --help                      Show this help message',
    '',
    'Environment Variables:',
    '  PHAROS_HOME                     Workspace directory (default: ~/.pharos-v2)',
    '  PHAROS_PORT / PHAROS_HOST       Server port and bind host',
    '  PHAROS_SEED                     Set to 0 to disable starter demo seeding',
    '  PHAROS_AUTH_TOKEN               Optional Bearer/Basic secret for network deployments (required on non-loopback hosts)',
    '  PHAROS_AUTH_SCOPE               "all" (default) or "mcp" (loopback behind SSO reverse proxies)',
    '  PHAROS_ALLOWED_HOSTS            Optional comma-separated extra Host headers allowed beyond loopback',
    '  PHAROS_ALLOWED_ORIGINS          Optional comma-separated extra Origin headers allowed for mutations',
    '  PHAROS_IMPORT_ROOTS             Optional delimiter-separated server directories allowed for sourcePath imports',
    '  PHAROS_ALLOW_UNAUTHENTICATED_LAN Set to 1 to explicitly permit non-loopback binds without full built-in auth',
    '  PHAROS_ENV_LABEL                Optional environment tag shown on /api/health and <title>',
    '  PHAROS_IMPULSE_DIR              Optional path to a local Impulse repo/package (auto-detects ../impulse)',
    '',
    'Quick Start:',
    '  pnpm pharos setup               Configure Antigravity, Claude Code, Codex, and Cursor',
    '  pnpm pharos                     Start the local workspace at http://127.0.0.1:4310',
    '  pnpm pharos --no-seed           Start with a blank workspace (no starter examples)',
  ].join('\n');
}

function listBackupsReadOnly(backupsDir: string): string[] {
  if (!existsSync(backupsDir)) return [];
  return readdirSync(backupsDir)
    .filter((f) => f.startsWith('pharos-') && f.endsWith('.db'))
    .map((f) => join(backupsDir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs || b.localeCompare(a));
}

function countTableIfPresent(db: DatabaseSync, table: string): number {
  const exists = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name?: string } | undefined;
  if (!exists?.name) return 0;
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM "${table}"`).get() as
    { cnt?: number } | undefined;
  return Number(row?.cnt ?? 0);
}

/**
 * Inspects a Pharos workspace read-only without creating missing directories or database files.
 */
export function inspectWorkspaceStatus(homeDir?: string): PharosStatusInfo {
  const paths = resolvePharosPaths(homeDir);
  const backups = listBackupsReadOnly(paths.backupsDir);
  const dbExists = existsSync(paths.dbPath);
  const frictionPath = join(paths.homeDir, 'friction.db');
  const frictionProbe = inspectFrictionDbReadOnly(frictionPath, 7);
  const friction = frictionProbe.state === 'ok' ? frictionProbe.summary : null;
  const frictionError = frictionProbe.state === 'error' ? frictionProbe.error : null;

  if (!dbExists) {
    return {
      homeDir: paths.homeDir,
      dbPath: paths.dbPath,
      filesDir: paths.filesDir,
      backupsDir: paths.backupsDir,
      dbExists: false,
      dbSizeBytes: 0,
      projects: 0,
      documents: 0,
      items: 0,
      files: 0,
      backups: backups.length,
      latestBackup: backups[0] ?? null,
      friction,
      frictionError,
    };
  }

  const dbSizeBytes = statSync(paths.dbPath).size;
  return withReadOnlySqliteNoSideFiles(paths.dbPath, (db) => ({
    homeDir: paths.homeDir,
    dbPath: paths.dbPath,
    filesDir: paths.filesDir,
    backupsDir: paths.backupsDir,
    dbExists: true,
    dbSizeBytes,
    projects: countTableIfPresent(db, 'projects'),
    documents: countTableIfPresent(db, 'documents'),
    items: countTableIfPresent(db, 'items'),
    files: countTableIfPresent(db, 'files'),
    backups: backups.length,
    latestBackup: backups[0] ?? null,
    friction,
    frictionError,
  }));
}

export function formatWorkspaceStatus(info: PharosStatusInfo): string {
  const dbLine = info.dbExists
    ? `${info.dbPath} (${formatBytes(info.dbSizeBytes)})`
    : `${info.dbPath} (not created yet)`;
  const backupLine = info.latestBackup
    ? `${info.backups} (latest: ${basename(info.latestBackup)})`
    : String(info.backups);

  let frictionLine = 'No local events recorded yet (7d)';
  if (info.frictionError) {
    frictionLine = `Unavailable (${info.frictionError})`;
  } else if (info.friction && info.friction.totalEvents > 0) {
    const f = info.friction;
    const activeDayWord = f.byDay.length === 1 ? 'active day' : 'active days';
    const parts = [
      `${f.totalEvents} events (${f.windowDays}d)`,
      `${f.countsByKind.checkin_complete} check-ins${
        f.medianCheckinMs !== null ? ` (${f.medianCheckinMs}ms median)` : ''
      }`,
      `${f.countsByKind.quick_back} quick-backs`,
      `${f.countsByKind.report_bounce} bounces`,
      ...(f.findboxAbandonRate !== null
        ? [`Find abandon ${Math.round(f.findboxAbandonRate * 100)}%`]
        : []),
      `${f.byDay.length} ${activeDayWord}`,
    ];
    frictionLine = parts.join(' · ');
  }

  return [
    'Pharos Workspace Status',
    `  Workspace:  ${info.homeDir}`,
    `  Database:   ${dbLine}`,
    `  Projects:   ${info.projects}`,
    `  Reports:    ${info.documents}`,
    `  Tasks:      ${info.items}`,
    `  Files:      ${info.files}`,
    `  Backups:    ${backupLine}`,
    `  Friction:   ${frictionLine}`,
  ].join('\n');
}

export function runStatusCommand(options?: {
  homeDir?: string;
  writeOut?: (line: string) => void;
}): PharosStatusInfo {
  const info = inspectWorkspaceStatus(options?.homeDir);
  options?.writeOut?.(formatWorkspaceStatus(info));
  return info;
}

export function runBackupCommand(options?: {
  homeDir?: string;
  writeOut?: (line: string) => void;
}): { backupFile: string; totalBackups: number } {
  const paths = resolvePharosPaths(options?.homeDir);
  if (!existsSync(paths.dbPath)) {
    throw new Error(
      `No Pharos database found at ${paths.dbPath}. Start Pharos first before creating a backup.`,
    );
  }
  const store = new PharosStore(options?.homeDir);
  try {
    const backupFile = store.backupDatabase(7);
    const totalBackups = store.listBackups().length;
    options?.writeOut?.(`Backup saved: ${backupFile}`);
    options?.writeOut?.(`Total backups kept: ${totalBackups}`);
    return { backupFile, totalBackups };
  } finally {
    store.close();
  }
}

export function runBackupsCommand(options?: {
  homeDir?: string;
  writeOut?: (line: string) => void;
}): { backupsDir: string; backups: string[] } {
  const paths = resolvePharosPaths(options?.homeDir);
  const backups = listBackupsReadOnly(paths.backupsDir);
  if (backups.length === 0) {
    options?.writeOut?.(`No backups found in ${paths.backupsDir}.`);
  } else {
    for (const file of backups) {
      options?.writeOut?.(file);
    }
  }
  return { backupsDir: paths.backupsDir, backups };
}

export function runRestoreCommand(
  file: string,
  options?: { homeDir?: string; writeOut?: (line: string) => void },
): { restoredFrom: string; dbPath: string; safetyBackupPath: string | null } {
  const paths = resolvePharosPaths(options?.homeDir);
  const resolvedBackup = resolve(file);
  const res = PharosStore.restoreDatabase(resolvedBackup, options?.homeDir);
  options?.writeOut?.(`Restored database from: ${res.restoredFrom}`);
  options?.writeOut?.(`Active database: ${paths.dbPath}`);
  if (res.safetyBackupPath) {
    options?.writeOut?.(`Previous database saved at: ${res.safetyBackupPath}`);
  }
  return {
    restoredFrom: res.restoredFrom,
    dbPath: paths.dbPath,
    safetyBackupPath: res.safetyBackupPath,
  };
}

export interface CheckReportResult {
  ok: boolean;
  file: string;
  byteLength: number;
  maxBytes: number;
  stage?: 'io' | 'html' | 'diagram' | 'chart' | 'motion' | 'compile';
  errors: string[];
  warnings: string[];
  lintHints: string[];
  diagramCount: number;
  chartCount: number;
  references: { fileIds: string[]; itemIds: string[] };
  metrics?: VisualReportLintResult['metrics'];
  videoSuggestion: ReportVideoSuggestion | null;
}

/**
 * Pure, SQLite-free visual report gate (`pharos check <report.html>`).
 * Runs the exact `@pharos/schema` `validateAndLintReport` pipeline + display compilation check
 * so agents can verify HTML safety, declarative diagrams/charts, Swiss editorial quality, and
 * Impulse video thresholds locally before publishing.
 */
export function runCheckCommand(
  file: string,
  options?: {
    takeaway?: string;
    kind?: string;
    strict?: boolean;
    json?: boolean;
    writeOut?: (line: string) => void;
    writeErr?: (line: string) => void;
  },
): CheckReportResult {
  const resolved = resolve(file);
  const strict = Boolean(options?.strict);
  const emit = (result: CheckReportResult): CheckReportResult => {
    if (options?.json) {
      options.writeOut?.(JSON.stringify(result, null, 2));
      return result;
    }
    const kb = (result.byteLength / 1024).toFixed(1);
    const statusTag = result.ok ? 'PASS' : 'FAIL';
    const counts = `${kb} KB · ${result.diagramCount} diagram${result.diagramCount === 1 ? '' : 's'} · ${result.chartCount} chart${result.chartCount === 1 ? '' : 's'} · ${result.warnings.length} warning${result.warnings.length === 1 ? '' : 's'}`;
    options?.writeOut?.(`[${statusTag}] ${basename(result.file)} (${counts})`);
    for (const err of result.errors) {
      options?.writeOut?.(`  error: ${err}`);
    }
    for (const warn of result.warnings) {
      options?.writeOut?.(`  warn:  ${warn}`);
    }
    for (const hint of result.lintHints) {
      options?.writeOut?.(`  hint:  ${hint}`);
    }
    if (result.videoSuggestion) {
      options?.writeOut?.(
        `  video: ${result.videoSuggestion.reason} (skill: ${result.videoSuggestion.skill})`,
      );
    }
    return result;
  };

  if (!existsSync(resolved)) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: 0,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: 'io',
      errors: [`Report HTML file not found: ${resolved}`],
      warnings: [],
      lintHints: [],
      diagramCount: 0,
      chartCount: 0,
      references: { fileIds: [], itemIds: [] },
      videoSuggestion: null,
    });
  }

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(resolved);
  } catch (err) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: 0,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: 'io',
      errors: [err instanceof Error ? err.message : String(err)],
      warnings: [],
      lintHints: [],
      diagramCount: 0,
      chartCount: 0,
      references: { fileIds: [], itemIds: [] },
      videoSuggestion: null,
    });
  }
  if (!stat.isFile()) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: 0,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: 'io',
      errors: [`Path is not a regular file: ${resolved}`],
      warnings: [],
      lintHints: [],
      diagramCount: 0,
      chartCount: 0,
      references: { fileIds: [], itemIds: [] },
      videoSuggestion: null,
    });
  }
  if (stat.size > MAX_REPORT_HTML_BYTES) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: stat.size,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: 'html',
      errors: [
        `Report HTML exceeds ${Math.round(MAX_REPORT_HTML_BYTES / 1024)} KB limit (${Math.round(stat.size / 1024)} KB).`,
      ],
      warnings: [],
      lintHints: [],
      diagramCount: 0,
      chartCount: 0,
      references: { fileIds: [], itemIds: [] },
      videoSuggestion: null,
    });
  }

  let rawBuf: Buffer;
  try {
    rawBuf = readFileSync(resolved);
  } catch (err) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: 0,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: 'io',
      errors: [err instanceof Error ? err.message : String(err)],
      warnings: [],
      lintHints: [],
      diagramCount: 0,
      chartCount: 0,
      references: { fileIds: [], itemIds: [] },
      videoSuggestion: null,
    });
  }
  const html = rawBuf.toString('utf-8');
  const validation = validateAndLintReport(html, {
    ...(options?.takeaway !== undefined ? { takeaway: options.takeaway } : {}),
    ...(options?.kind !== undefined ? { kind: options.kind } : {}),
  });

  if (!validation.ok) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: rawBuf.byteLength,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: validation.stage,
      errors: [formatReportValidationError(validation)],
      warnings: [],
      lintHints: [],
      diagramCount: 0,
      chartCount: 0,
      references: { fileIds: [], itemIds: [] },
      videoSuggestion: null,
    });
  }

  // Dry-run display compilation to guarantee diagrams/charts/frame framing never throw at serve time
  try {
    prepareReportForDisplay(html, basename(resolved));
  } catch (err) {
    return emit({
      ok: false,
      file: resolved,
      byteLength: rawBuf.byteLength,
      maxBytes: MAX_REPORT_HTML_BYTES,
      stage: 'compile',
      errors: [`Display compilation failed: ${err instanceof Error ? err.message : String(err)}`],
      warnings: validation.lint.warnings,
      lintHints: validation.lintHints,
      diagramCount: validation.diagramCount,
      chartCount: validation.chartCount,
      references: validation.references,
      metrics: validation.lint.metrics,
      videoSuggestion: validation.videoSuggestion,
    });
  }

  const ok = !strict || validation.lint.warnings.length === 0;
  return emit({
    ok,
    file: resolved,
    byteLength: rawBuf.byteLength,
    maxBytes: MAX_REPORT_HTML_BYTES,
    errors: [],
    warnings: validation.lint.warnings,
    lintHints: validation.lintHints,
    diagramCount: validation.diagramCount,
    chartCount: validation.chartCount,
    references: validation.references,
    metrics: validation.lint.metrics,
    videoSuggestion: validation.videoSuggestion,
  });
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => {
    process.stdout.write(`${line}\n`);
  },
  stderr: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  options?: { registerSignalHandlers?: boolean },
): Promise<number> {
  let parsed: ParsedCliCommand;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }

  try {
    switch (parsed.command) {
      case 'help':
        io.stdout(formatCliHelp());
        return 0;

      case 'version':
        io.stdout(`pharos ${readServerPackageVersion()}`);
        return 0;

      case 'status':
        runStatusCommand({
          ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
          writeOut: io.stdout,
        });
        return 0;

      case 'backup':
        runBackupCommand({
          ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
          writeOut: io.stdout,
        });
        return 0;

      case 'backups':
        runBackupsCommand({
          ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
          writeOut: io.stdout,
        });
        return 0;

      case 'restore':
        runRestoreCommand(parsed.file, {
          ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
          writeOut: io.stdout,
        });
        return 0;

      case 'mcp':
        await startPharosMcpStdio({
          ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
          ...(options?.registerSignalHandlers !== undefined
            ? { registerSignalHandlers: options.registerSignalHandlers }
            : {}),
        });
        return 0;

      case 'setup':
        runSetupCommand({
          ...(parsed.agents !== undefined ? { agents: parsed.agents } : {}),
          ...(parsed.url !== undefined ? { url: parsed.url } : {}),
          ...(parsed.token !== undefined ? { token: parsed.token } : {}),
          ...(parsed.tokenEnv !== undefined ? { tokenEnv: parsed.tokenEnv } : {}),
          ...(parsed.projectId !== undefined ? { projectId: parsed.projectId } : {}),
          ...(parsed.projectDir !== undefined ? { projectDir: parsed.projectDir } : {}),
          ...(parsed.includeHook !== undefined ? { includeHook: parsed.includeHook } : {}),
          ...(parsed.dryRun !== undefined ? { dryRun: parsed.dryRun } : {}),
          ...(parsed.uninstall !== undefined ? { uninstall: parsed.uninstall } : {}),
          writeOut: io.stdout,
        });
        return 0;

      case 'impulse':
        return runImpulseCli(parsed.args, {
          stdout: io.stdout,
          stderr: io.stderr,
        });

      case 'check': {
        const res = runCheckCommand(parsed.file, {
          ...(parsed.takeaway !== undefined ? { takeaway: parsed.takeaway } : {}),
          ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
          ...(parsed.strict !== undefined ? { strict: parsed.strict } : {}),
          ...(parsed.json !== undefined ? { json: parsed.json } : {}),
          writeOut: io.stdout,
          writeErr: io.stderr,
        });
        return res.ok ? 0 : 1;
      }

      case 'start':
        await startPharosServer({
          ...(parsed.port !== undefined ? { port: parsed.port } : {}),
          ...(parsed.host !== undefined ? { host: parsed.host } : {}),
          ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
          ...(parsed.seed !== undefined ? { seed: parsed.seed } : {}),
          ...(options?.registerSignalHandlers !== undefined
            ? { registerSignalHandlers: options.registerSignalHandlers }
            : {}),
          logger: {
            log: (msg?: unknown) => io.stdout(String(msg ?? '')),
            warn: (msg?: unknown) => io.stderr(String(msg ?? '')),
          },
        });
        return 0;
    }
  } catch (err) {
    io.stderr(`[pharos] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (isDirectExecution(import.meta.url)) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) {
        process.exitCode = code;
      }
    })
    .catch((err) => {
      process.stderr.write(`[pharos] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
