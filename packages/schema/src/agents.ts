/**
 * Shared agent-identity normalization for Pharos schema, server, and web UI.
 *
 * Handles both direct agent names ("claude", "Codex", "gemini", "otopus", "muno")
 * and orchestrator-scoped run claims ("otopus:wo_123", "otopus:claude#7",
 * "otopus:antigravity#12") cleanly without hardcoding a single orchestrator.
 */

export type AgentVendor = 'claude' | 'gemini' | 'codex';

export interface ParsedAgentIdentity {
  /** Original trimmed identity string. */
  raw: string;
  /** Lowercased mention handle for `@tag` syntax (e.g. "otopus:claude#7" -> "otopus", "Build Bot" -> "build-bot", "Claude Opus 5.5" -> "claude-opus-5-5"). */
  baseHandle: string;
  /** Canonical lowercased recipient target stored in `to` (e.g. "otopus:claude#7" -> "otopus", "Build Bot" -> "build bot"). */
  canonicalTarget: string;
  /** Lowercased orchestrator prefix when scoped with `:` or `#`, else undefined. */
  orchestrator?: string;
  /** Underlying runner name when scoped with a recognized/named runner, else undefined. */
  runner?: string;
  /** Canonical vendor family when recognized without matching human surnames or substrings like "otopus". */
  canonicalVendor?: AgentVendor;
  /** Run or work-order identifier suffix when present, else undefined. */
  runId?: string;
  /** Clean human-readable claim label (e.g. "Otopus (Claude)", "Otopus", or original plain name). */
  displayName: string;
  /** Clean grouped label for Connected Agents / mention picker (e.g. "Otopus", "Codex"). */
  groupDisplayName: string;
}

const CLAUDE_VENDOR_RE = /(?:^|[^a-z])(?:claude|opus|sonnet|haiku|fable|anthropic)(?:$|[^a-z])/i;
const GEMINI_VENDOR_RE = /(?:^|[^a-z])(?:gemini|antigravity|agy)(?:$|[^a-z])/i;
const CODEX_VENDOR_RE = /(?:^|[^a-z])(?:codex|chatgpt|gpt|sol|openai)(?:$|[^a-z])/i;

/**
 * Allowed qualifier/version words alongside a vendor keyword in multi-token labels
 * (e.g. "Claude Opus 5.5", "Claude Fable 5.2", "GPT-6.2 Sol", "Codex Astra 6.3") so
 * human names like "Claude Martin" or "Claude-Martin" are NOT misclassified as AI agents
 * in display/discovery lists.
 */
const VENDOR_MULTIWORD_TOKEN_RE =
  /^(?:claude|opus|sonnet|haiku|fable|anthropic|gemini|antigravity|agy|codex|chatgpt|gpt|sol|openai|astra|neon|carbon|helium|hydrogen|orchestrator|code|cli|pro|flash|lite|ultra|mini|max|nano|turbo|thinking|reasoning|preview|beta|alpha|latest|agent|bot|ai|model|chat|studio|desktop|web|app|high|xhigh|medium|low|fast|o[1-9][a-z0-9-]*|v?\d+(?:\.\d+)*[a-z]?)$/i;

const ORCHESTRATOR_COLON_RE =
  /^([a-zA-Z][a-zA-Z0-9_-]{1,31}):([a-zA-Z0-9._-]+?)(?:#([a-zA-Z0-9._-]+))?$/;
const ORCHESTRATOR_HASH_RE = /^([a-zA-Z][a-zA-Z0-9_-]{1,31})#([a-zA-Z0-9._-]+)$/;
const VALID_MENTION_HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const RESERVED_NON_AGENT_HANDLES = new Set(['owner', 'you', 'all', 'everyone', 'pharos']);
const INVISIBLE_IDENTITY_CHARS_RE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const RESERVED_OWNER_IDENTITIES = new Set(['owner', 'you']);
const KNOWN_NON_VENDOR_AGENT_HANDLES = new Set(['otopus', 'muno']);
const GENERIC_AGENT_WORD_RE = /\b(?:agents?|bots?|orchestrator|runner|worker)\b/i;

const KNOWN_RUNNER_LABELS: Record<string, string> = {
  claude: 'Claude',
  'claude-code': 'Claude Code',
  anthropic: 'Claude',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  agy: 'Antigravity',
  codex: 'Codex',
  chatgpt: 'ChatGPT',
  openai: 'Codex',
};

function titleCaseHandle(raw: string): string {
  const clean = raw.trim();
  if (!clean) return clean;
  const lower = clean.toLowerCase();
  if (KNOWN_RUNNER_LABELS[lower]) return KNOWN_RUNNER_LABELS[lower]!;
  // Preserve mixed/intentional capitalization (e.g. "Codex", "Alex Rivera", "AutoGPT")
  if (clean !== lower) return clean;
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function normalizeHandleSegment(lower: string): string {
  // Turn version dots between digits ("5.5", "6.2.1") into hyphens so versioned agents
  // like "Claude Opus 5.5" or "gpt-5.5" produce clean @-mention handles without matching domain names ("qa.bot").
  let prev = lower;
  let next = prev.replace(/(\d)\.(\d)/g, '$1-$2');
  while (next !== prev) {
    prev = next;
    next = prev.replace(/(\d)\.(\d)/g, '$1-$2');
  }
  return next.replace(/\s+/g, '-');
}

function matchBroadVendorToken(text: string): AgentVendor | undefined {
  const s = text.trim();
  if (!s) return undefined;
  if (CLAUDE_VENDOR_RE.test(s)) return 'claude';
  if (GEMINI_VENDOR_RE.test(s)) return 'gemini';
  if (CODEX_VENDOR_RE.test(s)) return 'codex';
  return undefined;
}

function matchVendorString(text: string): AgentVendor | undefined {
  const s = text.trim();
  if (!s) return undefined;
  // For multi-token strings (spaces, hyphens, underscores, slashes, parens), require every
  // token to be a recognized vendor/model/version qualifier so human names like "Claude Martin"
  // or "Claude-Martin" do not become workspace-wide agents.
  if (/[\s_/-]/.test(s)) {
    const tokens = s
      .split(/[\s/()]+/)
      .flatMap((part) => part.split(/[-_]+/))
      .filter(Boolean);
    if (tokens.length === 0 || !tokens.every((t) => VENDOR_MULTIWORD_TOKEN_RE.test(t))) {
      return undefined;
    }
  }
  return matchBroadVendorToken(s);
}

/**
 * Fail-closed vendor detector used strictly for review-gate independence checks so
 * unfamiliar suffixes/qualifiers (e.g. "Claude Code (laptop)", "Claude Next 9", "claude-code:wo_1")
 * never bypass self-review prevention while still keeping "otopus" disjoint from "opus".
 */
function broadAgentVendor(raw: string | null | undefined): AgentVendor | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return undefined;
  const colonMatch = ORCHESTRATOR_COLON_RE.exec(trimmed);
  if (colonMatch && !RESERVED_NON_AGENT_HANDLES.has(colonMatch[1]!.toLowerCase())) {
    return matchBroadVendorToken(colonMatch[2]!) ?? matchBroadVendorToken(colonMatch[1]!);
  }
  const hashMatch = ORCHESTRATOR_HASH_RE.exec(trimmed);
  if (hashMatch && !RESERVED_NON_AGENT_HANDLES.has(hashMatch[1]!.toLowerCase())) {
    return matchBroadVendorToken(hashMatch[1]!);
  }
  return matchBroadVendorToken(trimmed);
}

/**
 * Resolves the canonical vendor family ("claude" | "gemini" | "codex") using non-letter
 * boundaries and multi-token qualifier checks so names like "otopus", "Claude Martin",
 * or "Claude-Martin" never misclassify as AI agents.
 * For colon-prefixed claims (`<prefix>:<rest>`), checks `<rest>` first then falls back to `<prefix>`
 * (e.g. `claude-code:wo_1` -> `claude`).
 */
export function canonicalAgentVendor(raw: string | null | undefined): AgentVendor | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return undefined;
  const colonMatch = ORCHESTRATOR_COLON_RE.exec(trimmed);
  if (colonMatch && !RESERVED_NON_AGENT_HANDLES.has(colonMatch[1]!.toLowerCase())) {
    return matchVendorString(colonMatch[2]!) ?? matchVendorString(colonMatch[1]!);
  }
  const hashMatch = ORCHESTRATOR_HASH_RE.exec(trimmed);
  if (hashMatch && !RESERVED_NON_AGENT_HANDLES.has(hashMatch[1]!.toLowerCase())) {
    return matchVendorString(hashMatch[1]!);
  }
  return matchVendorString(trimmed);
}

/**
 * Parses a direct or orchestrator-scoped agent identity into normalized parts for
 * display, grouping, mention tagging, and independent-reviewer enforcement.
 */
export function parseAgentIdentity(raw: string): ParsedAgentIdentity {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      raw: '',
      baseHandle: '',
      canonicalTarget: '',
      displayName: '',
      groupDisplayName: '',
    };
  }

  const colonMatch = ORCHESTRATOR_COLON_RE.exec(trimmed);
  if (colonMatch && !RESERVED_NON_AGENT_HANDLES.has(colonMatch[1]!.toLowerCase())) {
    const prefix = colonMatch[1]!;
    const middle = colonMatch[2]!;
    const hashSuffix = colonMatch[3];
    const orchestrator = prefix.toLowerCase();
    const orchLabel = titleCaseHandle(prefix);
    const middleVendor = matchVendorString(middle);
    const vendor = middleVendor ?? matchVendorString(prefix);

    if (hashSuffix) {
      // Format: <orchestrator>:<runner>#<runId> (e.g. otopus:claude#7)
      const runnerLabel = titleCaseHandle(middle);
      return {
        raw: trimmed,
        baseHandle: orchestrator,
        canonicalTarget: orchestrator,
        orchestrator,
        runner: middle.toLowerCase(),
        ...(vendor ? { canonicalVendor: vendor } : {}),
        runId: hashSuffix,
        displayName: `${orchLabel} (${runnerLabel})`,
        groupDisplayName: orchLabel,
      };
    }

    if (middleVendor) {
      // Format: <orchestrator>:<vendor> (e.g. otopus:claude, otopus:antigravity)
      const runnerLabel = titleCaseHandle(middle);
      return {
        raw: trimmed,
        baseHandle: orchestrator,
        canonicalTarget: orchestrator,
        orchestrator,
        runner: middle.toLowerCase(),
        canonicalVendor: middleVendor,
        displayName: `${orchLabel} (${runnerLabel})`,
        groupDisplayName: orchLabel,
      };
    }

    // Format: <orchestrator>:<opaqueOrderId> (e.g. otopus:wo_a1b2c3 or claude-code:wo_1)
    return {
      raw: trimmed,
      baseHandle: orchestrator,
      canonicalTarget: orchestrator,
      orchestrator,
      ...(vendor ? { canonicalVendor: vendor } : {}),
      runId: middle,
      displayName: orchLabel,
      groupDisplayName: orchLabel,
    };
  }

  const hashMatch = ORCHESTRATOR_HASH_RE.exec(trimmed);
  if (hashMatch && !RESERVED_NON_AGENT_HANDLES.has(hashMatch[1]!.toLowerCase())) {
    const prefix = hashMatch[1]!;
    const runId = hashMatch[2]!;
    const orchestrator = prefix.toLowerCase();
    const orchLabel = titleCaseHandle(prefix);
    const vendor = matchVendorString(prefix);
    return {
      raw: trimmed,
      baseHandle: orchestrator,
      canonicalTarget: orchestrator,
      orchestrator,
      ...(vendor ? { canonicalVendor: vendor } : {}),
      runId,
      displayName: orchLabel,
      groupDisplayName: orchLabel,
    };
  }

  const lower = trimmed.toLowerCase();
  const baseHandle = normalizeHandleSegment(lower);
  const vendor = matchVendorString(trimmed);
  const groupDisplayName =
    vendor || KNOWN_NON_VENDOR_AGENT_HANDLES.has(lower) ? titleCaseHandle(trimmed) : trimmed;

  return {
    raw: trimmed,
    baseHandle,
    canonicalTarget: lower,
    ...(vendor ? { canonicalVendor: vendor } : {}),
    displayName: trimmed,
    groupDisplayName,
  };
}

/** Formats a raw `claimedBy` value for calm UI display while preserving plain names verbatim. */
export function formatAgentClaimLabel(raw: string): string {
  return parseAgentIdentity(raw).displayName;
}

/** True when the identity is a scoped orchestrator claim (e.g. `otopus:wo_1`, `otopus:claude#7`). */
export function isOrchestratorAgentIdentity(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  return Boolean(parseAgentIdentity(raw).orchestrator);
}

/**
 * Normalizes an agent or person identifier to a valid lowercase `@handle` when taggable,
 * returning `null` for reserved/non-taggable values (`owner`, `all`, `pharos`, invalid chars).
 */
export function normalizeAgentMentionHandle(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  const parsed = parseAgentIdentity(trimmed);
  if (!parsed.baseHandle || RESERVED_NON_AGENT_HANDLES.has(parsed.baseHandle)) return null;
  return VALID_MENTION_HANDLE_RE.test(parsed.baseHandle) ? parsed.baseHandle : null;
}

/**
 * True when two actor names represent the same underlying identity for review-gate
 * independence checks (fail-closed: prevents self-review across aliases, device-tagged
 * model labels like "Claude Code (laptop)", or orchestrator claims like `otopus:claude#7`
 * and `claude-code:wo_1`).
 */
export function agentMatchesIdentity(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const aTrim = a?.trim() ?? '';
  const bTrim = b?.trim() ?? '';
  if (!aTrim || !bTrim) return false;
  const aLower = aTrim.toLowerCase();
  const bLower = bTrim.toLowerCase();
  if (aLower === bLower) return true;
  if (aLower === 'owner' || bLower === 'owner') return false;

  const pa = parseAgentIdentity(aTrim);
  const pb = parseAgentIdentity(bTrim);
  if (pa.baseHandle && pa.baseHandle === pb.baseHandle) return true;
  const va = pa.canonicalVendor ?? broadAgentVendor(aTrim);
  const vb = pb.canonicalVendor ?? broadAgentVendor(bTrim);
  if (va && vb && va === vb) {
    return true;
  }
  return false;
}

/** Normalize actor labels for reserved-name checks, including invisible Unicode characters. */
export function normalizeIdentityLabel(raw: string): string {
  return raw.normalize('NFKC').replace(INVISIBLE_IDENTITY_CHARS_RE, '').trim().toLowerCase();
}

/** True for reserved owner identities ("owner" or "you") and their normalized aliases. */
export function isReservedOwnerIdentity(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && RESERVED_OWNER_IDENTITIES.has(normalizeIdentityLabel(raw));
}

/**
 * True when a claimant fits an assignment's scope. Unlike review identity matching,
 * direct vendors and orchestrator runners stay separate, and opaque scoped assignments
 * require an exact identity. A bare recognized orchestrator covers its own scoped runs.
 */
export function agentMatchesClaimScope(
  assignee: string | null | undefined,
  claimant: string | null | undefined,
): boolean {
  const assigned = assignee?.trim() ?? '';
  if (!assigned) return true;
  if (isReservedOwnerIdentity(assigned) || isReservedOwnerIdentity(claimant)) return false;

  const claimed = claimant?.trim() ?? '';
  if (!claimed) return false;
  if (assigned.toLowerCase() === claimed.toLowerCase()) return true;

  const assignment = parseAgentIdentity(assigned);
  const claim = parseAgentIdentity(claimed);
  if (assignment.orchestrator) {
    if (assignment.orchestrator !== claim.orchestrator || !assignment.runner || !claim.runner) {
      return false;
    }
    const assignedVendor = canonicalAgentVendor(assignment.runner);
    return Boolean(assignedVendor && assignedVendor === canonicalAgentVendor(claim.runner));
  }

  if (assignment.canonicalVendor) {
    return !claim.orchestrator && assignment.canonicalVendor === claim.canonicalVendor;
  }
  return Boolean(
    claim.orchestrator &&
    isRecognizedAgentName(assigned) &&
    assignment.baseHandle === claim.orchestrator,
  );
}

/**
 * True when a name represents an AI agent, orchestrator, or bot (excluding `owner` and plain
 * human names like "Alex Rivera", "Claude Martin", or "Claude-Martin").
 */
export function isRecognizedAgentName(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (RESERVED_NON_AGENT_HANDLES.has(lower)) return false;
  const parsed = parseAgentIdentity(trimmed);
  if (parsed.orchestrator || parsed.canonicalVendor) return true;
  if (KNOWN_NON_VENDOR_AGENT_HANDLES.has(parsed.baseHandle)) return true;
  return GENERIC_AGENT_WORD_RE.test(trimmed);
}
