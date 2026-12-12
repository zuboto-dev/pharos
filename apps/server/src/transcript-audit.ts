import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MCP_TOOL_NAMES, type FrictionSummary } from '@pharos/schema';
import { LocalFrictionLedger } from './friction-ledger.js';

const MS_PER_DAY = 86_400_000;

export type RepairCategory =
  | 'discovery_uncertainty'
  | 'viewer_clipping_flicker'
  | 'badge_ambiguity'
  | 'search_click_mismatch'
  | 'report_lint_retry'
  | 'general_mismatch_repair';

export interface TranscriptAuditOptions {
  /** Number of trailing days to scan (default 7; pass 0 for all history). */
  days?: number;
  now?: Date;
  /** Override Claude Code projects root (defaults to ~/.claude/projects). */
  claudeProjectsDir?: string | null;
  /** Override Antigravity CLI brain root (defaults to ~/.gemini/antigravity-cli/brain). */
  antigravityBrainDir?: string | null;
  /** Optional local friction.db path (read-only summary merge). */
  frictionDbPath?: string | null;
}

export interface SourceAuditMetrics {
  sessionsScanned: number;
  humanSessions: number;
  humanTurns: number;
  repairTurns: number;
  repairTurnRate: number | null;
  mcpToolCalls: Record<string, number>;
  publishSessions: number;
  publishFirstPassSessions: number;
  publishRetrySessions: number;
  publishFirstPassRate: number | null;
  inboxPollingSessions: number;
  snapshotPollingSessions: number;
  inboxToSnapshotRatio: number | null;
  toolErrors: number;
  repairByCategory: Record<RepairCategory, number>;
}

export interface TranscriptAuditReport {
  generatedAt: string;
  windowDays: number;
  privacyGuarantee: 'zero_pii_aggregate_only';
  claudeCode: SourceAuditMetrics;
  antigravity: SourceAuditMetrics;
  combined: SourceAuditMetrics;
  uiFriction: FrictionSummary | null;
}

const REPAIR_PATTERNS: Array<{ category: RepairCategory; pattern: RegExp }> = [
  {
    category: 'discovery_uncertainty',
    pattern:
      /\b(where\s+(did|is|are)|can'?t\s+find|cannot\s+find|not\s+showing|missing\s+(report|comment|item|inbox)|where\s+it\s+landed)\b/i,
  },
  {
    category: 'viewer_clipping_flicker',
    pattern:
      /\b(clipp(?:ed|ing)|cut\s+off|iframe\s+height|flicker(?:s|ing)?|scroll\s+jump|double\s+scroll|toc\s+jump)\b/i,
  },
  {
    category: 'badge_ambiguity',
    pattern:
      /\b(badge\s+count|what\s+does\s+(the|that)\s+(number|count|badge)\s+mean|unread\s+count|stale\s+count|number\s+means)\b/i,
  },
  {
    category: 'search_click_mismatch',
    pattern: /\b(findbox|copies?\s+instead\s+of\s+open|click\s+didn'?t\s+open|cmd\+k|⌘k)\b/i,
  },
  {
    category: 'report_lint_retry',
    pattern: /\b(qualityWarnings|revisionNeeded|lint\s+warning|re-?publish(?:ed|ing)?\s+report)\b/i,
  },
  {
    category: 'general_mismatch_repair',
    pattern:
      /\b(why\s+(is|isn'?t|doesn'?t|didn'?t|aren'?t|won'?t)|still\s+(broken|not|missing|wrong)|i\s+don'?t\s+(get|see|understand)|didn'?t\s+work|not\s+working|wrong\s+(place|project|icon|count))\b/i,
  },
];

const PHAROS_TOOL_SET = new Set<string>(MCP_TOOL_NAMES);

function emptyMetrics(): SourceAuditMetrics {
  const mcpToolCalls: Record<string, number> = {};
  for (const name of MCP_TOOL_NAMES) mcpToolCalls[name] = 0;
  return {
    sessionsScanned: 0,
    humanSessions: 0,
    humanTurns: 0,
    repairTurns: 0,
    repairTurnRate: null,
    mcpToolCalls,
    publishSessions: 0,
    publishFirstPassSessions: 0,
    publishRetrySessions: 0,
    publishFirstPassRate: null,
    inboxPollingSessions: 0,
    snapshotPollingSessions: 0,
    inboxToSnapshotRatio: null,
    toolErrors: 0,
    repairByCategory: {
      discovery_uncertainty: 0,
      viewer_clipping_flicker: 0,
      badge_ambiguity: 0,
      search_click_mismatch: 0,
      report_lint_retry: 0,
      general_mismatch_repair: 0,
    },
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function finalizeMetrics(m: SourceAuditMetrics): SourceAuditMetrics {
  m.repairTurnRate = m.humanTurns > 0 ? round3(m.repairTurns / m.humanTurns) : null;
  m.publishFirstPassRate =
    m.publishSessions > 0 ? round3(m.publishFirstPassSessions / m.publishSessions) : null;
  m.inboxToSnapshotRatio =
    m.snapshotPollingSessions > 0
      ? round3(m.inboxPollingSessions / m.snapshotPollingSessions)
      : null;
  return m;
}

function combineMetrics(a: SourceAuditMetrics, b: SourceAuditMetrics): SourceAuditMetrics {
  const out = emptyMetrics();
  out.sessionsScanned = a.sessionsScanned + b.sessionsScanned;
  out.humanSessions = a.humanSessions + b.humanSessions;
  out.humanTurns = a.humanTurns + b.humanTurns;
  out.repairTurns = a.repairTurns + b.repairTurns;
  out.publishSessions = a.publishSessions + b.publishSessions;
  out.publishFirstPassSessions = a.publishFirstPassSessions + b.publishFirstPassSessions;
  out.publishRetrySessions = a.publishRetrySessions + b.publishRetrySessions;
  out.inboxPollingSessions = a.inboxPollingSessions + b.inboxPollingSessions;
  out.snapshotPollingSessions = a.snapshotPollingSessions + b.snapshotPollingSessions;
  out.toolErrors = a.toolErrors + b.toolErrors;
  for (const name of MCP_TOOL_NAMES) {
    out.mcpToolCalls[name] = (a.mcpToolCalls[name] ?? 0) + (b.mcpToolCalls[name] ?? 0);
  }
  for (const cat of Object.keys(out.repairByCategory) as RepairCategory[]) {
    out.repairByCategory[cat] = a.repairByCategory[cat] + b.repairByCategory[cat];
  }
  return finalizeMetrics(out);
}

function unwrapJsonString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim() || null;
    } catch {
      return trimmed.slice(1, -1).trim() || null;
    }
  }
  return trimmed;
}

function normalizePharosToolName(rawName: unknown, rawArgs?: unknown): string | null {
  const name = unwrapJsonString(rawName);
  if (!name) return null;
  // Direct MCP tool name: mcp__pharos__publish_document or publish_document
  const stripped = name.replace(/^mcp__pharos__/, '');
  if (PHAROS_TOOL_SET.has(stripped)) return stripped;
  // Lazy MCP tool wrapper: call_mcp_tool({ ServerName: 'pharos' | '"pharos"', ToolName: 'publish_document' | '"publish_document"' })
  if (name === 'call_mcp_tool' && rawArgs && typeof rawArgs === 'object') {
    const obj = rawArgs as Record<string, unknown>;
    const server = unwrapJsonString(obj['ServerName'] ?? obj['serverName']);
    const tool = unwrapJsonString(obj['ToolName'] ?? obj['toolName']);
    if (server === 'pharos' && tool && PHAROS_TOOL_SET.has(tool)) {
      return tool;
    }
  }
  return null;
}

function extractPublishedDocId(rawArgs: unknown): string | null {
  if (!rawArgs || typeof rawArgs !== 'object') return null;
  const obj = rawArgs as Record<string, unknown>;
  const rawInner = obj['Arguments'] ?? obj;

  let inner: Record<string, unknown> | null = null;
  if (rawInner && typeof rawInner === 'object') {
    inner = rawInner as Record<string, unknown>;
  } else if (typeof rawInner === 'string') {
    try {
      const parsed = JSON.parse(rawInner);
      if (parsed && typeof parsed === 'object') inner = parsed as Record<string, unknown>;
    } catch {
      // Compact transcript.jsonl may truncate large Arguments JSON inside html; extract id/title safely
      const idMatch = rawInner.match(/"id"\s*:\s*"([^"\\]+)"/);
      if (idMatch?.[1]) return idMatch[1].trim();
      const titleMatch =
        rawInner.match(/"title"\s*:\s*"([^"\\]+)"/) ??
        rawInner.match(/<title>([^<]{2,120})<\/title>/i);
      if (titleMatch?.[1]) return `title:${titleMatch[1].trim().toLowerCase()}`;
      return null;
    }
  }
  if (!inner) return null;
  const id = unwrapJsonString(inner['id']);
  if (id) return id;
  const title = unwrapJsonString(inner['title']);
  if (title) return `title:${title.toLowerCase()}`;
  return null;
}

function classifyRepairText(text: string): RepairCategory[] {
  const hits: RepairCategory[] = [];
  for (const { category, pattern } of REPAIR_PATTERNS) {
    if (pattern.test(text)) hits.push(category);
  }
  return hits;
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function scanClaudeCodeDir(
  projectsDir: string | null,
  cutoffMs: number,
): SourceAuditMetrics {
  const metrics = emptyMetrics();
  if (!projectsDir || !existsSync(projectsDir)) return finalizeMetrics(metrics);

  let entries: string[];
  try {
    entries = readdirSync(projectsDir);
  } catch {
    return finalizeMetrics(metrics);
  }

  const pharosDirs = entries.filter((name) => name.toLowerCase().includes('pharos'));
  for (const dirName of pharosDirs) {
    const fullDir = join(projectsDir, dirName);
    let files: string[];
    try {
      files = readdirSync(fullDir).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }

    for (const file of files) {
      const filePath = join(fullDir, file);
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(filePath).mtimeMs;
      } catch {
        continue;
      }
      if (cutoffMs > 0 && mtimeMs < cutoffMs) continue;

      let raw: string;
      try {
        raw = readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }

      let sessionHasActivityInWindow = false;
      let sessionHumanTurns = 0;
      let sessionInbox = false;
      let sessionSnapshot = false;
      const publishDocCounts = new Map<string, number>();
      let anonymousPublishes = 0;

      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const ts = parseTimestampMs(obj['timestamp']);
        if (cutoffMs > 0 && ts !== null && ts < cutoffMs) continue;
        sessionHasActivityInWindow = true;

        const msg = obj['message'] as Record<string, unknown> | undefined;
        const type = obj['type'];

        // Human user turns (excluding tool_result echoes and meta system injections)
        if (type === 'user' && !obj['isMeta'] && msg) {
          const content = msg['content'];
          let humanText = '';
          if (typeof content === 'string') {
            humanText = content;
          } else if (Array.isArray(content)) {
            for (const block of content) {
              if (!block || typeof block !== 'object') continue;
              const b = block as Record<string, unknown>;
              if (b['type'] === 'text' && typeof b['text'] === 'string') {
                humanText += `${b['text']}\n`;
              } else if (b['type'] === 'tool_result' && b['is_error'] === true) {
                metrics.toolErrors += 1;
              }
            }
          }
          const trimmed = humanText.trim();
          if (trimmed && !trimmed.startsWith('<command-') && !trimmed.startsWith('<local-command')) {
            sessionHumanTurns += 1;
            metrics.humanTurns += 1;
            const cats = classifyRepairText(trimmed);
            if (cats.length > 0) {
              metrics.repairTurns += 1;
              for (const c of cats) metrics.repairByCategory[c] += 1;
            }
          }
        }

        // Assistant tool_use blocks
        if (type === 'assistant' && msg && Array.isArray(msg['content'])) {
          for (const block of msg['content']) {
            if (!block || typeof block !== 'object') continue;
            const b = block as Record<string, unknown>;
            if (b['type'] !== 'tool_use') continue;
            const tool = normalizePharosToolName(b['name'], b['input']);
            if (!tool) continue;
            metrics.mcpToolCalls[tool] = (metrics.mcpToolCalls[tool] ?? 0) + 1;
            if (tool === 'list_inbox') sessionInbox = true;
            if (tool === 'project_snapshot') sessionSnapshot = true;
            if (tool === 'publish_document') {
              const docKey = extractPublishedDocId(b['input']);
              if (docKey) {
                publishDocCounts.set(docKey, (publishDocCounts.get(docKey) ?? 0) + 1);
              } else {
                anonymousPublishes += 1;
              }
            }
          }
        }
      }

      if (!sessionHasActivityInWindow) continue;
      metrics.sessionsScanned += 1;
      if (sessionHumanTurns > 0) metrics.humanSessions += 1;
      if (sessionInbox) metrics.inboxPollingSessions += 1;
      if (sessionSnapshot) metrics.snapshotPollingSessions += 1;

      const totalPublishes =
        anonymousPublishes + [...publishDocCounts.values()].reduce((s, n) => s + n, 0);
      if (totalPublishes > 0) {
        metrics.publishSessions += 1;
        const hadRetry =
          [...publishDocCounts.values()].some((n) => n >= 2) ||
          (publishDocCounts.size === 0 && anonymousPublishes >= 2);
        if (hadRetry) metrics.publishRetrySessions += 1;
        else metrics.publishFirstPassSessions += 1;
      }
    }
  }

  return finalizeMetrics(metrics);
}

function scanAntigravityDir(
  brainDir: string | null,
  cutoffMs: number,
): SourceAuditMetrics {
  const metrics = emptyMetrics();
  if (!brainDir || !existsSync(brainDir)) return finalizeMetrics(metrics);

  let convDirs: string[];
  try {
    convDirs = readdirSync(brainDir);
  } catch {
    return finalizeMetrics(metrics);
  }

  for (const conv of convDirs) {
    const transcriptPath = join(brainDir, conv, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(transcriptPath)) continue;

    let mtimeMs = 0;
    try {
      mtimeMs = statSync(transcriptPath).mtimeMs;
    } catch {
      continue;
    }
    if (cutoffMs > 0 && mtimeMs < cutoffMs) continue;

    let raw: string;
    try {
      raw = readFileSync(transcriptPath, 'utf8');
    } catch {
      continue;
    }

    // Only scan Pharos-scoped sessions (mentions Pharos MCP tools or apps/pharos)
    if (!/pharos|publish_document|project_snapshot|upsert_progress/i.test(raw)) continue;

    let sessionHasActivityInWindow = false;
    let sessionHumanTurns = 0;
    let sessionInbox = false;
    let sessionSnapshot = false;
    const publishDocCounts = new Map<string, number>();
    let anonymousPublishes = 0;
    let sawRevisionNeeded = false;

    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const ts = parseTimestampMs(obj['created_at']);
      if (cutoffMs > 0 && ts !== null && ts < cutoffMs) continue;
      sessionHasActivityInWindow = true;

      const stepType = obj['type'];
      if (stepType === 'USER_INPUT' && typeof obj['content'] === 'string') {
        const text = obj['content'].trim();
        if (text) {
          sessionHumanTurns += 1;
          metrics.humanTurns += 1;
          const cats = classifyRepairText(text);
          if (cats.length > 0) {
            metrics.repairTurns += 1;
            for (const c of cats) metrics.repairByCategory[c] += 1;
          }
        }
      }

      if (stepType === 'PLANNER_RESPONSE' && Array.isArray(obj['tool_calls'])) {
        for (const tc of obj['tool_calls']) {
          if (!tc || typeof tc !== 'object') continue;
          const call = tc as Record<string, unknown>;
          const rawArgs = call['args'] ?? call['arguments'];
          const tool = normalizePharosToolName(call['name'], rawArgs);
          if (!tool) continue;
          metrics.mcpToolCalls[tool] = (metrics.mcpToolCalls[tool] ?? 0) + 1;
          if (tool === 'list_inbox') sessionInbox = true;
          if (tool === 'project_snapshot') sessionSnapshot = true;
          if (tool === 'publish_document') {
            const docKey = extractPublishedDocId(rawArgs);
            if (docKey) {
              publishDocCounts.set(docKey, (publishDocCounts.get(docKey) ?? 0) + 1);
            } else {
              anonymousPublishes += 1;
            }
          }
        }
      }

      if (typeof obj['content'] === 'string') {
        if (obj['content'].includes('"revisionNeeded": true') || obj['content'].includes('"revisionNeeded":true')) {
          sawRevisionNeeded = true;
        }
        if (
          obj['status'] === 'ERROR' ||
          obj['content'].includes('Command exited with code 1') ||
          obj['content'].includes('Encountered error in tool execution')
        ) {
          metrics.toolErrors += 1;
        }
      }
    }

    if (!sessionHasActivityInWindow) continue;
    metrics.sessionsScanned += 1;
    if (sessionHumanTurns > 0) metrics.humanSessions += 1;
    if (sessionInbox) metrics.inboxPollingSessions += 1;
    if (sessionSnapshot) metrics.snapshotPollingSessions += 1;

    const totalPublishes =
      anonymousPublishes + [...publishDocCounts.values()].reduce((s, n) => s + n, 0);
    if (totalPublishes > 0) {
      metrics.publishSessions += 1;
      const hadRetry =
        sawRevisionNeeded ||
        [...publishDocCounts.values()].some((n) => n >= 2) ||
        (publishDocCounts.size === 0 && anonymousPublishes >= 2);
      if (hadRetry) metrics.publishRetrySessions += 1;
      else metrics.publishFirstPassSessions += 1;
    }
  }

  return finalizeMetrics(metrics);
}

/**
 * Runs a strictly read-only, zero-PII aggregate audit across local Claude Code and
 * Antigravity transcripts (plus optional local SQLite friction ledger summary).
 */
export function runTranscriptAudit(options: TranscriptAuditOptions = {}): TranscriptAuditReport {
  const now = options.now ?? new Date();
  const windowDays = options.days === undefined ? 7 : Math.max(0, Math.floor(options.days));
  const cutoffMs = windowDays > 0 ? now.getTime() - windowDays * MS_PER_DAY : 0;

  const home = homedir();
  const claudeDir =
    options.claudeProjectsDir === undefined
      ? join(home, '.claude', 'projects')
      : options.claudeProjectsDir;
  const agyDir =
    options.antigravityBrainDir === undefined
      ? join(home, '.gemini', 'antigravity-cli', 'brain')
      : options.antigravityBrainDir;

  const claudeCode = scanClaudeCodeDir(claudeDir, cutoffMs);
  const antigravity = scanAntigravityDir(agyDir, cutoffMs);
  const combined = combineMetrics(claudeCode, antigravity);

  let uiFriction: FrictionSummary | null = null;
  const frictionPath =
    options.frictionDbPath === undefined
      ? join(home, '.pharos-v2', 'friction.db')
      : options.frictionDbPath;

  if (frictionPath && existsSync(frictionPath)) {
    const ledger = new LocalFrictionLedger(frictionPath);
    try {
      uiFriction = ledger.summarize(windowDays > 0 ? Math.min(windowDays, 30) : 30, now);
    } finally {
      ledger.close();
    }
  }

  return {
    generatedAt: now.toISOString(),
    windowDays,
    privacyGuarantee: 'zero_pii_aggregate_only',
    claudeCode,
    antigravity,
    combined,
    uiFriction,
  };
}

export function formatTranscriptAuditText(report: TranscriptAuditReport): string {
  const pct = (v: number | null) => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);
  const c = report.combined;
  const lines = [
    `Pharos Observational Gate Audit (last ${report.windowDays === 0 ? 'all' : `${report.windowDays}d`} · zero-PII aggregate)`,
    `Generated: ${report.generatedAt}`,
    '',
    `Sessions scanned: ${c.sessionsScanned} (${c.humanSessions} human-initiated; Claude Code ${report.claudeCode.sessionsScanned}, Antigravity ${report.antigravity.sessionsScanned})`,
    `Human turns: ${c.humanTurns} · Repair turns: ${c.repairTurns} (${pct(c.repairTurnRate)})`,
    `publish_document first-pass rate: ${c.publishFirstPassSessions}/${c.publishSessions} (${pct(c.publishFirstPassRate)}) · Multi-pass retries: ${c.publishRetrySessions}`,
    `Polling ratio (list_inbox / project_snapshot sessions): ${c.inboxPollingSessions}/${c.snapshotPollingSessions} (${pct(c.inboxToSnapshotRatio)})`,
    `Tool/command errors observed: ${c.toolErrors}`,
    '',
    'Repair breakdown:',
    `  Discovery uncertainty (F4):   ${c.repairByCategory.discovery_uncertainty}`,
    `  Viewer clip/flicker (F5):     ${c.repairByCategory.viewer_clipping_flicker}`,
    `  Badge ambiguity (F3):         ${c.repairByCategory.badge_ambiguity}`,
    `  Search click mismatch (F1):   ${c.repairByCategory.search_click_mismatch}`,
    `  Report lint retries:          ${c.repairByCategory.report_lint_retry}`,
    `  General mismatch/repair:      ${c.repairByCategory.general_mismatch_repair}`,
  ];

  if (report.uiFriction) {
    const f = report.uiFriction;
    lines.push(
      '',
      `Local UI friction ledger (${f.windowDays}d): ${f.totalEvents} events`,
      `  Quick backs (<3s): ${f.countsByKind.quick_back} · Report bounces (<3s): ${f.countsByKind.report_bounce}`,
      `  FindBox opens: ${f.countsByKind.findbox_open} · copies: ${f.countsByKind.findbox_copy} · abandons: ${f.countsByKind.findbox_abandon} (${pct(f.findboxAbandonRate)})`,
      `  Check-ins: ${f.countsByKind.checkin_complete} · Median duration: ${f.medianCheckinMs === null ? 'n/a' : `${Math.round(f.medianCheckinMs / 1000)}s`}`,
    );
  } else {
    lines.push('', 'Local UI friction ledger: not yet populated (0 local events).');
  }
  return lines.join('\n');
}
