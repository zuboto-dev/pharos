import { z } from 'zod';
import { parseAgentIdentity } from './agents.js';

/** Built-in individual agent handles recognized everywhere in Pharos comments. */
export const BUILTIN_AGENT_HANDLES = ['claude', 'gemini', 'codex'] as const;

/** Built-in handles reserved by Pharos so custom groups cannot shadow them. */
export const RESERVED_MENTION_HANDLES: ReadonlySet<string> = new Set([
  'all',
  'everyone',
  'owner',
  'claude',
  'gemini',
  'codex',
  'reviewers',
  'assignee',
]);

export const MentionGroupHandleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z][a-z0-9_-]{1,31}$/,
    'Handle must start with a letter and use 2–32 lowercase letters, digits, hyphens, or underscores.',
  )
  .refine(
    (h) => !RESERVED_MENTION_HANDLES.has(h),
    'Handle conflicts with a built-in target or group.',
  );

export const MentionGroupSchema = z.object({
  handle: MentionGroupHandleSchema,
  label: z.string().trim().min(1).max(60),
  members: z
    .array(z.string().trim().min(1).max(60))
    .min(1, 'A group must include at least one member.')
    .max(20),
});
export type MentionGroup = z.infer<typeof MentionGroupSchema>;

export const UpdateMentionGroupsInputSchema = z.object({
  groups: z
    .array(MentionGroupSchema)
    .max(50)
    .refine(
      (groups) => {
        const seen = new Set<string>();
        for (const g of groups) {
          if (seen.has(g.handle)) return false;
          seen.add(g.handle);
        }
        return true;
      },
      { message: 'Mention group handles must be unique.' },
    ),
});
export type UpdateMentionGroupsInput = z.infer<typeof UpdateMentionGroupsInputSchema>;

/** Splits a stored comment recipient string (`"claude"`, `"claude,codex"`, `"all"`) into unique lowercase targets. */
export function parseRecipientTargets(to: string | null | undefined): string[] {
  if (!to) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of to.split(',')) {
    const clean = part.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/** Normalizes one or more resolved targets into the canonical stored `to` string (`"all"`, `"claude"`, `"claude,codex"`, or `undefined`). */
export function formatRecipientTargets(targets: readonly string[]): string | undefined {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of targets) {
    const clean = raw.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    if (clean === 'all' || clean === 'everyone') return 'all';
    seen.add(clean);
    unique.push(clean);
  }
  return unique.length > 0 ? unique.join(',') : undefined;
}

/**
 * True when `to` (single or comma-separated targets) routes a comment to `target`.
 * `"all"` reaches everyone except `author` (when `author` is provided).
 */
export function recipientIncludes(
  to: string | null | undefined,
  target: string,
  author?: string,
): boolean {
  const targets = parseRecipientTargets(to);
  if (targets.length === 0) return false;
  const targetLower = target.trim().toLowerCase();
  if (!targetLower) return false;
  const targetParsed = parseAgentIdentity(targetLower);
  if (targets.includes(targetLower)) return true;
  if (targetParsed.orchestrator) {
    // Scoped orchestrator run (e.g. otopus:claude#7, claude-code:wo_1, build-bot:claude#7)
    // receives notes addressed to its base handle or equivalent non-scoped spelling ("claude code",
    // "build bot"), NEVER notes explicitly addressed to a different sibling run ("otopus:codex#8").
    if (
      targets.some((t) => {
        const parsed = parseAgentIdentity(t);
        return !parsed.orchestrator && parsed.baseHandle === targetParsed.baseHandle;
      })
    ) {
      return true;
    }
  } else if (
    targetParsed.baseHandle &&
    targets.some((t) => {
      const parsed = parseAgentIdentity(t);
      return parsed.baseHandle === targetParsed.baseHandle;
    })
  ) {
    // Base/plain targets match equivalent spellings ("Build Bot" <-> "build-bot") and receive
    // notes addressed to scoped runs under their orchestrator ("otopus:codex#8" -> "otopus").
    return true;
  }
  if (targets.includes('all')) {
    const authorLower = author?.trim().toLowerCase();
    if (!authorLower) return true;
    if (authorLower === targetLower) return false;
    const authorParsed = parseAgentIdentity(authorLower);
    if (authorParsed.baseHandle && authorParsed.baseHandle === targetParsed.baseHandle) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * True when a comment targets the owner: either explicitly includes `"owner"`,
 * or targets `"all"` and was authored by someone other than `"owner"`.
 */
export function isRecipientForOwner(to: string | null | undefined, author?: string): boolean {
  const targets = parseRecipientTargets(to);
  if (targets.length === 0) return false;
  if (targets.includes('owner')) return true;
  return targets.includes('all') && author?.trim().toLowerCase() !== 'owner';
}

/**
 * True ONLY when a comment is addressed exclusively to `"owner"` (and not authored by `"owner"`).
 * Automatic passive-read clearing and decision-answer auto-resolve require owner-only routing so
 * mixed handoffs like `@owner @codex` or `@all` are never silently cleared out of another agent's inbox.
 */
export function isRecipientOwnerOnly(to: string | null | undefined, author?: string): boolean {
  if (author?.trim().toLowerCase() === 'owner') return false;
  const targets = parseRecipientTargets(to);
  return targets.length === 1 && targets[0] === 'owner';
}

/**
 * Masks fenced code blocks (` ``` ` / `~~~`) and CommonMark inline code spans (single or
 * multi-backtick runs like `` ``@codex`` ``) with spaces while preserving exact string length
 * and line breaks so character offsets remain identical to the original text.
 */
function maskCodeSpans(text: string): string {
  // Split by UTF-16 code unit so regex match indices stay 1:1 even around surrogate pairs (e.g. emoji)
  const chars = text.split('');
  const n = chars.length;
  let i = 0;

  while (i < n) {
    // Check for fenced code block at start of line (up to 3 leading spaces)
    const atLineStart = i === 0 || chars[i - 1] === '\n';
    if (atLineStart) {
      let j = i;
      while (j < n && j - i < 3 && chars[j] === ' ') j += 1;
      const fenceChar = chars[j];
      if (fenceChar === '`' || fenceChar === '~') {
        let fenceLen = 0;
        while (j + fenceLen < n && chars[j + fenceLen] === fenceChar) fenceLen += 1;
        if (fenceLen >= 3) {
          // For backtick fences, info string up to newline must not contain backticks (CommonMark)
          let lineEnd = j + fenceLen;
          let invalidInfo = false;
          while (lineEnd < n && chars[lineEnd] !== '\n') {
            if (fenceChar === '`' && chars[lineEnd] === '`') {
              invalidInfo = true;
              break;
            }
            lineEnd += 1;
          }
          if (!invalidInfo) {
            // Scan forward line-by-line until a matching closing fence or EOF
            let k = lineEnd < n ? lineEnd + 1 : n;
            let blockEnd = n;
            while (k < n) {
              let ls = k;
              while (ls < n && ls - k < 3 && chars[ls] === ' ') ls += 1;
              let closeLen = 0;
              while (ls + closeLen < n && chars[ls + closeLen] === fenceChar) closeLen += 1;
              let tail = ls + closeLen;
              while (tail < n && (chars[tail] === ' ' || chars[tail] === '\t' || chars[tail] === '\r')) {
                tail += 1;
              }
              if (closeLen >= fenceLen && (tail === n || chars[tail] === '\n')) {
                blockEnd = tail;
                break;
              }
              while (k < n && chars[k] !== '\n') k += 1;
              if (k < n) k += 1;
            }
            for (let p = i; p < blockEnd; p += 1) {
              if (chars[p] !== '\n') chars[p] = ' ';
            }
            i = blockEnd;
            continue;
          }
        }
      }
    }

    // Inline code spans: opening run of `runLen` backticks matched by exact closing run of `runLen`
    if (chars[i] === '`') {
      let runLen = 0;
      while (i + runLen < n && chars[i + runLen] === '`') runLen += 1;
      let search = i + runLen;
      let closeEnd = -1;
      while (search < n) {
        if (chars[search] === '`') {
          let closeLen = 0;
          while (search + closeLen < n && chars[search + closeLen] === '`') closeLen += 1;
          if (closeLen === runLen) {
            closeEnd = search + closeLen;
            break;
          }
          search += closeLen;
        } else {
          search += 1;
        }
      }
      if (closeEnd !== -1) {
        for (let p = i; p < closeEnd; p += 1) {
          if (chars[p] !== '\n') chars[p] = ' ';
        }
        i = closeEnd;
        continue;
      }
      // Unmatched backtick run: skip entire run as literal text
      i += runLen;
      continue;
    }

    i += 1;
  }

  return chars.join('');
}

const MENTION_TOKEN_RE =
  /(^|[\s(\[{,:;—–-])(@([a-zA-Z][a-zA-Z0-9_-]{0,31}))(?![a-zA-Z0-9_/-]|\.[a-zA-Z0-9])/g;

export interface MentionTokenSpan {
  /** Lowercased handle without leading `@` (e.g. `"codex"`, `"reviewers"`). */
  token: string;
  /** Original substring including leading `@` (e.g. `"@Codex"`). */
  raw: string;
  /** Inclusive character offset of `@` in the original string. */
  start: number;
  /** Exclusive character offset after the handle in the original string. */
  end: number;
}

/**
 * Shared tokenizer for comment `@handle` mentions used by both recipient resolution and UI
 * highlighting so code spans, emails, and scoped package names (`@pharos/schema`) are treated
 * identically everywhere.
 */
export function findMentionTokenSpans(body: string): MentionTokenSpan[] {
  if (!body || !body.includes('@')) return [];
  const masked = maskCodeSpans(body);
  const out: MentionTokenSpan[] = [];
  MENTION_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_TOKEN_RE.exec(masked))) {
    const prefix = m[1] ?? '';
    const full = m[2]!;
    const handle = m[3]!.toLowerCase();
    const start = m.index + prefix.length;
    const end = start + full.length;
    out.push({
      token: handle,
      raw: body.slice(start, end),
      start,
      end,
    });
  }
  return out;
}

/**
 * Extracts raw `@handle` tokens (lowercased, unique, in appearance order) from comment text,
 * ignoring email addresses, scoped package names (`@pharos/schema`), and code spans.
 */
export function extractMentionTokens(body: string): string[] {
  const spans = findMentionTokenSpans(body);
  if (spans.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const span of spans) {
    if (seen.has(span.token)) continue;
    seen.add(span.token);
    out.push(span.token);
  }
  return out;
}

export interface MentionResolutionContext {
  author?: string;
  reviewers?: readonly string[];
  assignee?: string;
  claimedBy?: string;
  knownTargets?: readonly string[];
  groups?: readonly MentionGroup[];
}

export interface MentionResolutionResult {
  /** Canonical stored `to` string (`"all"`, `"claude"`, `"claude,codex"`, or `undefined` for plain notes). */
  to?: string;
  /** `@handle` tokens that matched a known target, built-in group, or custom group. */
  matchedHandles: string[];
  /** Individual resolved recipient targets (or `['all']`). */
  resolvedTargets: string[];
  /** `@tokens` found in text that did not match any known target or group. */
  unresolvedTokens: string[];
}

function toHandleKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
}

/**
 * Resolves inline `@tag` mentions in comment text to canonical recipient target(s):
 * - `@all` / `@everyone` -> `"all"`
 * - `@reviewers` -> task's listed reviewers (excluding author)
 * - `@assignee` -> task's assignee and/or active claimant (excluding author)
 * - Custom groups from Settings (e.g. `@backend` -> its members, excluding author)
 * - Built-in agents (`@claude`, `@gemini`, `@codex`), `@owner` (when authored by an agent), and known project/task names
 * - No valid `@tags` -> `to: undefined` (plain note, no ping)
 */
export function resolveMentions(
  body: string,
  ctx: MentionResolutionContext = {},
): MentionResolutionResult {
  const tokens = extractMentionTokens(body);
  if (tokens.length === 0) {
    return { matchedHandles: [], resolvedTargets: [], unresolvedTokens: [] };
  }

  const authorLower = ctx.author?.trim().toLowerCase() ?? '';
  const groupByHandle = new Map<string, MentionGroup>();
  for (const g of ctx.groups ?? []) {
    groupByHandle.set(g.handle.trim().toLowerCase(), g);
  }

  // Map handle-form -> canonical lowercase target for known individuals (first-wins for client/server parity)
  const individualByHandle = new Map<string, string>();
  const registerHandle = (handle: string, target: string) => {
    if (!handle || !target || individualByHandle.has(handle)) return;
    individualByHandle.set(handle, target);
  };
  for (const agent of BUILTIN_AGENT_HANDLES) {
    registerHandle(agent, agent);
  }
  if (authorLower !== 'owner') {
    registerHandle('owner', 'owner');
  }
  for (const raw of [
    ...(ctx.knownTargets ?? []),
    ...(ctx.reviewers ?? []),
    ...(ctx.assignee ? [ctx.assignee] : []),
    ...(ctx.claimedBy ? [ctx.claimedBy] : []),
  ]) {
    const clean = raw.trim().toLowerCase();
    if (!clean || (clean === 'owner' && authorLower === 'owner')) continue;
    const parsed = parseAgentIdentity(raw);
    if (parsed.orchestrator && parsed.baseHandle) {
      if (!(parsed.baseHandle === 'owner' && authorLower === 'owner')) {
        registerHandle(parsed.baseHandle, parsed.baseHandle);
      }
      continue;
    }
    registerHandle(clean, clean);
    registerHandle(toHandleKey(clean), clean);
    if (parsed.baseHandle) {
      registerHandle(parsed.baseHandle, parsed.canonicalTarget || clean);
    }
  }

  const matchedHandles: string[] = [];
  const unresolvedTokens: string[] = [];
  const targets: string[] = [];
  const authorBase = authorLower ? parseAgentIdentity(authorLower).baseHandle : '';
  const isSameAsAuthor = (candidate: string) => {
    if (!authorLower) return false;
    const cLower = candidate.trim().toLowerCase();
    if (cLower === authorLower) return true;
    const cBase = parseAgentIdentity(cLower).baseHandle;
    return Boolean(authorBase && cBase && cBase === authorBase);
  };
  const normalizeExpandedTarget = (raw: string): string => {
    const parsed = parseAgentIdentity(raw);
    return parsed.orchestrator && parsed.baseHandle
      ? parsed.baseHandle
      : raw.trim().toLowerCase();
  };

  const pushExpanded = (names: readonly (string | undefined)[]) => {
    for (const raw of names) {
      const clean = raw?.trim().toLowerCase();
      if (!clean) continue;
      if (clean === 'all' || clean === 'everyone') {
        targets.push('all');
        continue;
      }
      if (isSameAsAuthor(clean)) continue;
      targets.push(normalizeExpandedTarget(raw!));
    }
  };

  for (const token of tokens) {
    if (token === 'all' || token === 'everyone') {
      matchedHandles.push(token);
      targets.push('all');
      continue;
    }
    if (token === 'reviewers') {
      const revs = (ctx.reviewers ?? []).filter(
        (r) => Boolean(r.trim()) && !isSameAsAuthor(r),
      );
      if (revs.length > 0) {
        matchedHandles.push(token);
        pushExpanded(revs);
      } else {
        unresolvedTokens.push(token);
      }
      continue;
    }
    if (token === 'assignee') {
      const workers = [ctx.assignee, ctx.claimedBy]
        .filter((w): w is string => Boolean(w?.trim()) && !isSameAsAuthor(w!))
        .map(normalizeExpandedTarget);
      if (workers.length > 0) {
        matchedHandles.push(token);
        pushExpanded(workers);
      } else {
        unresolvedTokens.push(token);
      }
      continue;
    }
    const customGroup = groupByHandle.get(token);
    if (customGroup) {
      matchedHandles.push(token);
      pushExpanded(customGroup.members);
      continue;
    }
    const individual = individualByHandle.get(token);
    if (individual) {
      matchedHandles.push(token);
      targets.push(individual);
      continue;
    }
    unresolvedTokens.push(token);
  }

  const to = formatRecipientTargets(targets);
  const resolvedTargets = parseRecipientTargets(to);
  return {
    ...(to ? { to } : {}),
    matchedHandles,
    resolvedTargets,
    unresolvedTokens,
  };
}
