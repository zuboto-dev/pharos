import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MCP_TOOL_NAMES, type FrictionSummary } from '@pharos/schema';
import { summarizeFrictionDbReadOnly } from './friction-ledger.js';
import { resolvePharosPaths } from './paths.js';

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
  /** Optional local friction.db path (read-only summary merge; respects PHAROS_HOME when omitted). */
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

/**
 * Leading tags or harness boilerplate that identify injected system/hook/notification
 * messages rather than genuine human turns in Claude Code JSONL transcripts.
 */
const INJECTED_USER_PREFIXES = [
  /^<(?:command-|local-command|system-reminder|task-notification|user-prompt-submit-hook|SYSTEM_MESSAGE|environment_details|teammate-message|antml_)/i,
  /^This session is being continued from a previous conversation\b/i,
  /^The user hasn't heard from you\b/i,
  /^\[Request interrupted by user/i,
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
  const stripped = name.replace(/^mcp__pharos__/, '');
  if (PHAROS_TOOL_SET.has(stripped)) return stripped;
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

interface PublishCallIdentity {
  id: string | null;
  title: string | null;
}

function extractPublishIdentity(rawArgs: unknown): PublishCallIdentity {
  if (!rawArgs || typeof rawArgs !== 'object') return { id: null, title: null };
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
      const idMatch = rawInner.match(/"id"\s*:\s*"([^"\\]+)"/);
      const titleMatch =
        rawInner.match(/"title"\s*:\s*"([^"\\]+)"/) ??
        rawInner.match(/<title>([^<]{2,120})<\/title>/i);
      return {
        id: idMatch?.[1]?.trim() || null,
        title: titleMatch?.[1]?.trim().toLowerCase() || null,
      };
    }
  }
  if (!inner) return { id: null, title: null };
  const id = unwrapJsonString(inner['id']);
  const rawTitle = unwrapJsonString(inner['title']);
  const html = unwrapJsonString(inner['html']);
  const htmlTitle = !rawTitle && html ? html.match(/<title>([^<]{2,120})<\/title>/i)?.[1]?.trim() : null;
  return {
    id,
    title: (rawTitle ?? htmlTitle)?.toLowerCase() || null,
  };
}

function isPrepareHtmlUploadCall(rawArgs: unknown): boolean {
  let obj: Record<string, unknown> | null = null;
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    obj = rawArgs as Record<string, unknown>;
  } else if (typeof rawArgs === 'string' && rawArgs.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return /"prepareHtmlUpload"\s*:/i.test(rawArgs);
    }
  }
  return Boolean(obj && obj['prepareHtmlUpload'] !== undefined && obj['prepareHtmlUpload'] !== null);
}

/**
 * Tracks `publish_document` calls within a single session, linking calls that share
 * either an `id` or a normalized `title` (so an initial publish without `id` followed
 * by a revision publish with the returned `doc_...` id is accurately counted as a retry).
 */
class SessionPublishTracker {
  private totalCalls = 0;
  private clusterCount = 0;
  private idToCluster = new Map<string, number>();
  private titleToCluster = new Map<string, number>();
  private clusterCalls = new Map<number, number>();
  private sawRevisionNeeded = false;

  recordCall(ident: PublishCallIdentity): void {
    this.totalCalls += 1;
    const byId = ident.id ? this.idToCluster.get(ident.id) : undefined;
    const byTitle = ident.title ? this.titleToCluster.get(ident.title) : undefined;

    let cluster: number;
    if (byId !== undefined && byTitle !== undefined && byId !== byTitle) {
      // Merge the two clusters under byId
      const mergedCalls = (this.clusterCalls.get(byId) ?? 0) + (this.clusterCalls.get(byTitle) ?? 0);
      this.clusterCalls.set(byId, mergedCalls);
      this.clusterCalls.delete(byTitle);
      for (const [k, v] of this.idToCluster) if (v === byTitle) this.idToCluster.set(k, byId);
      for (const [k, v] of this.titleToCluster) if (v === byTitle) this.titleToCluster.set(k, byId);
      cluster = byId;
    } else if (byId !== undefined) {
      cluster = byId;
    } else if (byTitle !== undefined) {
      cluster = byTitle;
    } else {
      cluster = ++this.clusterCount;
      this.clusterCalls.set(cluster, 0);
    }

    this.clusterCalls.set(cluster, (this.clusterCalls.get(cluster) ?? 0) + 1);
    if (ident.id) this.idToCluster.set(ident.id, cluster);
    if (ident.title) this.titleToCluster.set(ident.title, cluster);
  }

  /**
   * Parse a `publish_document` response payload only, linking the server-returned
   * `document.id` + `document.title` into the existing publish cluster and recording
   * `revisionNeeded: true` without matching unrelated tool outputs or cross-object regex hits.
   */
  recordPublishResponseText(text: string): void {
    // Only inspect payloads that look like publish_document responses
    if (!/"qualityWarnings"|"revisionNeeded"|"reportUrl"/i.test(text)) return;
    let parsed: Record<string, unknown> | null = null;
    try {
      const candidate = JSON.parse(text);
      if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>;
    } catch {
      // Compact transcript.jsonl may truncate large JSON; try extracting the JSON prefix safely
      const start = text.indexOf('{');
      if (start >= 0) {
        try {
          const candidate = JSON.parse(text.slice(start));
          if (candidate && typeof candidate === 'object') {
            parsed = candidate as Record<string, unknown>;
          }
        } catch {
          parsed = null;
        }
      }
    }

    if (parsed) {
      if (parsed['revisionNeeded'] === true) this.sawRevisionNeeded = true;
      const doc = parsed['document'];
      if (doc && typeof doc === 'object') {
        const d = doc as Record<string, unknown>;
        const id = typeof d['id'] === 'string' && d['id'].startsWith('doc_') ? d['id'].trim() : null;
        const title = typeof d['title'] === 'string' && d['title'].trim() ? d['title'].trim().toLowerCase() : null;
        if (id && title) {
          const existing = this.titleToCluster.get(title) ?? this.idToCluster.get(id);
          if (existing !== undefined) {
            this.idToCluster.set(id, existing);
            this.titleToCluster.set(title, existing);
          }
        }
      }
      return;
    }

    // Truncated fallback (still scoped strictly to publish_document responses)
    if (/"revisionNeeded"\s*:\s*true/i.test(text)) {
      this.sawRevisionNeeded = true;
    }
    const docBlockMatch = text.match(/"document"\s*:\s*\{[\s\S]{0,600}/);
    if (docBlockMatch) {
      const idMatch = docBlockMatch[0].match(/"id"\s*:\s*"(doc_[^"\\]+)"/);
      const titleMatch = docBlockMatch[0].match(/"title"\s*:\s*"([^"\\]{1,160})"/);
      if (idMatch?.[1] && titleMatch?.[1]) {
        const id = idMatch[1].trim();
        const title = titleMatch[1].trim().toLowerCase();
        const existing = this.titleToCluster.get(title) ?? this.idToCluster.get(id);
        if (existing !== undefined) {
          this.idToCluster.set(id, existing);
          this.titleToCluster.set(title, existing);
        }
      }
    }
  }

  get hasPublishes(): boolean {
    return this.totalCalls > 0;
  }

  get hadRetry(): boolean {
    if (this.sawRevisionNeeded) return true;
    for (const count of this.clusterCalls.values()) {
      if (count >= 2) return true;
    }
    return false;
  }
}

function isInjectedUserMessage(trimmed: string): boolean {
  return INJECTED_USER_PREFIXES.some((re) => re.test(trimmed));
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

function extractToolResultText(block: Record<string, unknown>): string {
  const c = block['content'];
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>)['text'] === 'string') {
          return String((part as Record<string, unknown>)['text']);
        }
        return '';
      })
      .join('\n');
  }
  return '';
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

      const parsedLines: Array<{ obj: Record<string, unknown>; ts: number | null }> = [];
      let hasAnyTimestamp = false;
      let hasInWindowTimestamp = false;
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const ts = parseTimestampMs(obj['timestamp']);
          if (ts !== null) {
            hasAnyTimestamp = true;
            if (cutoffMs === 0 || ts >= cutoffMs) hasInWindowTimestamp = true;
          }
          parsedLines.push({ obj, ts });
        } catch {
          continue;
        }
      }
      if (cutoffMs > 0 && hasAnyTimestamp && !hasInWindowTimestamp) continue;

      let sessionHasActivityInWindow = false;
      let sessionHumanTurns = 0;
      let sessionInbox = false;
      let sessionSnapshot = false;
      const publishTracker = new SessionPublishTracker();
      const publishToolUseIds = new Set<string>();
      let awaitingUnkeyedPublishResult = false;

      for (const { obj, ts } of parsedLines) {
        if (cutoffMs > 0 && hasAnyTimestamp && (ts === null || ts < cutoffMs)) continue;
        sessionHasActivityInWindow = true;

        const msg = obj['message'] as Record<string, unknown> | undefined;
        const type = obj['type'];

        // Tool results & human user turns
        if (type === 'user' && msg) {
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
              } else if (b['type'] === 'tool_result') {
                if (b['is_error'] === true) metrics.toolErrors += 1;
                const toolUseId = typeof b['tool_use_id'] === 'string' ? b['tool_use_id'] : null;
                const isPublishResult =
                  (toolUseId !== null && publishToolUseIds.has(toolUseId)) ||
                  (toolUseId === null && awaitingUnkeyedPublishResult);
                if (isPublishResult) {
                  if (toolUseId === null) awaitingUnkeyedPublishResult = false;
                  const resultText = extractToolResultText(b);
                  if (resultText) publishTracker.recordPublishResponseText(resultText);
                }
              }
            }
          }
          const isSynthetic =
            obj['isMeta'] === true ||
            obj['isSidechain'] === true ||
            obj['isCompactSummary'] === true;
          const trimmed = humanText.trim();
          if (!isSynthetic && trimmed && !isInjectedUserMessage(trimmed)) {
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
            if (tool === 'publish_document' && !isPrepareHtmlUploadCall(b['input'])) {
              publishTracker.recordCall(extractPublishIdentity(b['input']));
              if (typeof b['id'] === 'string' && b['id']) {
                publishToolUseIds.add(b['id']);
              } else {
                awaitingUnkeyedPublishResult = true;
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

      if (publishTracker.hasPublishes) {
        metrics.publishSessions += 1;
        if (publishTracker.hadRetry) metrics.publishRetrySessions += 1;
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

    if (!/pharos|publish_document|project_snapshot|upsert_progress/i.test(raw)) continue;

    const parsedLines: Array<{ obj: Record<string, unknown>; ts: number | null }> = [];
    let hasAnyTimestamp = false;
    let hasInWindowTimestamp = false;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const ts = parseTimestampMs(obj['created_at']);
        if (ts !== null) {
          hasAnyTimestamp = true;
          if (cutoffMs === 0 || ts >= cutoffMs) hasInWindowTimestamp = true;
        }
        parsedLines.push({ obj, ts });
      } catch {
        continue;
      }
    }
    if (cutoffMs > 0 && hasAnyTimestamp && !hasInWindowTimestamp) continue;

    let sessionHasActivityInWindow = false;
    let sessionHumanTurns = 0;
    let sessionInbox = false;
    let sessionSnapshot = false;
    const publishTracker = new SessionPublishTracker();
    let pendingPublishResponses = 0;

    for (const { obj, ts } of parsedLines) {
      if (cutoffMs > 0 && hasAnyTimestamp && (ts === null || ts < cutoffMs)) continue;
      sessionHasActivityInWindow = true;

      const stepType = obj['type'];
      if (stepType === 'USER_INPUT' && typeof obj['content'] === 'string') {
        const text = obj['content'].trim();
        if (text && !isInjectedUserMessage(text)) {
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
        pendingPublishResponses = 0;
        for (const tc of obj['tool_calls']) {
          if (!tc || typeof tc !== 'object') continue;
          const call = tc as Record<string, unknown>;
          const rawArgs = call['args'] ?? call['arguments'];
          const tool = normalizePharosToolName(call['name'], rawArgs);
          if (!tool) continue;
          metrics.mcpToolCalls[tool] = (metrics.mcpToolCalls[tool] ?? 0) + 1;
          if (tool === 'list_inbox') sessionInbox = true;
          if (tool === 'project_snapshot') sessionSnapshot = true;
          if (tool === 'publish_document' && !isPrepareHtmlUploadCall(rawArgs)) {
            publishTracker.recordCall(extractPublishIdentity(rawArgs));
            pendingPublishResponses += 1;
          }
        }
      }

      if (typeof obj['content'] === 'string') {
        if (stepType === 'GENERIC' && pendingPublishResponses > 0) {
          if (/"qualityWarnings"|"revisionNeeded"|"reportUrl"/i.test(obj['content'])) {
            publishTracker.recordPublishResponseText(obj['content']);
            pendingPublishResponses -= 1;
          }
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

    if (publishTracker.hasPublishes) {
      metrics.publishSessions += 1;
      if (publishTracker.hadRetry) metrics.publishRetrySessions += 1;
      else metrics.publishFirstPassSessions += 1;
    }
  }

  return finalizeMetrics(metrics);
}

/**
 * Runs a strictly read-only, zero-PII aggregate audit across local Claude Code and
 * Antigravity transcripts (plus optional strictly read-only local SQLite friction ledger summary).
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
      ? join(resolvePharosPaths().homeDir, 'friction.db')
      : options.frictionDbPath;

  if (frictionPath && existsSync(frictionPath)) {
    uiFriction = summarizeFrictionDbReadOnly(
      frictionPath,
      windowDays > 0 ? Math.min(windowDays, 30) : 30,
      now,
    );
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
