import { describe, expect, it } from 'vitest';
import {
  agentMatchesIdentity,
  canonicalAgentVendor,
  formatAgentClaimLabel,
  isOrchestratorAgentIdentity,
  isRecognizedAgentName,
  normalizeAgentMentionHandle,
  parseAgentIdentity,
} from './agents.js';
import { recipientIncludes, resolveMentions } from './mentions.js';

describe('agent identity normalization & orchestrator claims', () => {
  it('uses non-letter boundaries so otopus never misclassifies as claude while vendor aliases still match', () => {
    expect(canonicalAgentVendor('otopus')).toBeUndefined();
    expect(canonicalAgentVendor('Otopus')).toBeUndefined();
    expect(canonicalAgentVendor('muno')).toBeUndefined();
    expect(canonicalAgentVendor('otopus:wo_a1b2c3')).toBeUndefined();
    expect(canonicalAgentVendor('Claude Martin')).toBeUndefined();
    expect(canonicalAgentVendor('Claude-Martin')).toBeUndefined();
    expect(canonicalAgentVendor('Gemini Smith')).toBeUndefined();
    expect(canonicalAgentVendor('Gemini-Smith')).toBeUndefined();

    expect(canonicalAgentVendor('claude')).toBe('claude');
    expect(canonicalAgentVendor('Claude Opus 5.5')).toBe('claude');
    expect(canonicalAgentVendor('Claude Fable 5.2')).toBe('claude');
    expect(canonicalAgentVendor('claude-code:wo_1')).toBe('claude');
    expect(canonicalAgentVendor('claude-opus-4')).toBe('claude');
    expect(canonicalAgentVendor('claude_code')).toBe('claude');
    expect(canonicalAgentVendor('otopus:claude#7')).toBe('claude');
    expect(canonicalAgentVendor('otopus:claude')).toBe('claude');

    expect(canonicalAgentVendor('gemini')).toBe('gemini');
    expect(canonicalAgentVendor('Gemini Pro')).toBe('gemini');
    expect(canonicalAgentVendor('antigravity')).toBe('gemini');
    expect(canonicalAgentVendor('otopus:antigravity#12')).toBe('gemini');
    expect(canonicalAgentVendor('otopus:agy#3')).toBe('gemini');

    expect(canonicalAgentVendor('codex')).toBe('codex');
    expect(canonicalAgentVendor('ChatGPT')).toBe('codex');
    expect(canonicalAgentVendor('GPT-6.2 Sol')).toBe('codex');
    expect(canonicalAgentVendor('Codex Astra 6.3')).toBe('codex');
    expect(canonicalAgentVendor('gpt-5')).toBe('codex');
    expect(canonicalAgentVendor('otopus:codex#4')).toBe('codex');
  });

  it('parses orchestrator-scoped claims cleanly for both opaque order IDs and vendor#run formats', () => {
    expect(parseAgentIdentity('otopus:claude#7')).toEqual({
      raw: 'otopus:claude#7',
      baseHandle: 'otopus',
      canonicalTarget: 'otopus',
      orchestrator: 'otopus',
      runner: 'claude',
      canonicalVendor: 'claude',
      runId: '7',
      displayName: 'Otopus (Claude)',
      groupDisplayName: 'Otopus',
    });

    expect(parseAgentIdentity('otopus:antigravity#12')).toEqual({
      raw: 'otopus:antigravity#12',
      baseHandle: 'otopus',
      canonicalTarget: 'otopus',
      orchestrator: 'otopus',
      runner: 'antigravity',
      canonicalVendor: 'gemini',
      runId: '12',
      displayName: 'Otopus (Antigravity)',
      groupDisplayName: 'Otopus',
    });

    expect(parseAgentIdentity('otopus:wo_a1b2c3')).toEqual({
      raw: 'otopus:wo_a1b2c3',
      baseHandle: 'otopus',
      canonicalTarget: 'otopus',
      orchestrator: 'otopus',
      runId: 'wo_a1b2c3',
      displayName: 'Otopus',
      groupDisplayName: 'Otopus',
    });

    expect(parseAgentIdentity('Build Bot')).toMatchObject({
      baseHandle: 'build-bot',
      canonicalTarget: 'build bot',
      displayName: 'Build Bot',
    });

    expect(formatAgentClaimLabel('otopus:claude#7')).toBe('Otopus (Claude)');
    expect(formatAgentClaimLabel('otopus:wo_a1b2c3')).toBe('Otopus');
    expect(formatAgentClaimLabel('Claude')).toBe('Claude');
    expect(formatAgentClaimLabel('Alex Rivera')).toBe('Alex Rivera');

    expect(isOrchestratorAgentIdentity('otopus:wo_1')).toBe(true);
    expect(isOrchestratorAgentIdentity('otopus:claude#7')).toBe(true);
    expect(isOrchestratorAgentIdentity('claude')).toBe(false);
    expect(isOrchestratorAgentIdentity('owner:fake')).toBe(false);
  });

  it('prevents self-review across orchestrator runner identities while allowing independent cross-vendor reviewers', () => {
    expect(agentMatchesIdentity('otopus:claude#7', 'claude')).toBe(true);
    expect(agentMatchesIdentity('otopus:claude#7', 'Claude')).toBe(true);
    expect(agentMatchesIdentity('otopus:claude#7', 'otopus')).toBe(true);
    expect(agentMatchesIdentity('otopus:claude#7', 'codex')).toBe(false);
    expect(agentMatchesIdentity('otopus:claude#7', 'gemini')).toBe(false);

    expect(agentMatchesIdentity('otopus:antigravity#12', 'gemini')).toBe(true);
    expect(agentMatchesIdentity('otopus:antigravity#12', 'codex')).toBe(false);

    expect(agentMatchesIdentity('otopus:wo_1', 'otopus')).toBe(true);
    expect(agentMatchesIdentity('otopus:wo_1', 'claude')).toBe(false);
    expect(agentMatchesIdentity('otopus:wo_1', 'codex')).toBe(false);

    expect(agentMatchesIdentity('claude', 'otopus')).toBe(false);
    expect(agentMatchesIdentity('owner', 'claude')).toBe(false);
    expect(agentMatchesIdentity('owner', 'owner')).toBe(true);

    // Fail-closed self-review checks for common aliases, device-tagged models, and vendor-prefixed runs
    expect(agentMatchesIdentity('Claude Fable 5.2', 'claude')).toBe(true);
    expect(agentMatchesIdentity('GPT-6.2 Sol', 'codex')).toBe(true);
    expect(agentMatchesIdentity('Claude Code (laptop)', 'claude')).toBe(true);
    expect(agentMatchesIdentity('claude-code:wo_1', 'claude')).toBe(true);
    expect(agentMatchesIdentity('ChatGPT', 'codex')).toBe(true);
    expect(agentMatchesIdentity('Claude Next 9 (mac)', 'claude')).toBe(true);
    expect(agentMatchesIdentity('Claude Next 9 (mac)', 'codex')).toBe(false);
  });

  it('recognizes workspace agents without misclassifying people or reserved words', () => {
    expect(isRecognizedAgentName('otopus')).toBe(true);
    expect(isRecognizedAgentName('muno')).toBe(true);
    expect(isRecognizedAgentName('otopus:wo_1')).toBe(true);
    expect(isRecognizedAgentName('custom-orch:run1')).toBe(true);
    expect(isRecognizedAgentName('Claude')).toBe(true);
    expect(isRecognizedAgentName('owner')).toBe(false);
    expect(isRecognizedAgentName('all')).toBe(false);
    expect(isRecognizedAgentName('Alex Rivera')).toBe(false);
    expect(isRecognizedAgentName('Claude Martin')).toBe(false);
    expect(isRecognizedAgentName('Claude-Martin')).toBe(false);
    expect(isRecognizedAgentName('Gemini Smith')).toBe(false);
    expect(isRecognizedAgentName('Gemini-Smith')).toBe(false);
    expect(isRecognizedAgentName('Build Bot')).toBe(true);
    expect(isRecognizedAgentName('ChatGPT')).toBe(true);
    expect(isRecognizedAgentName('GPT-6.2 Sol')).toBe(true);
    expect(isRecognizedAgentName('Claude Fable 5.2')).toBe(true);

    expect(normalizeAgentMentionHandle('otopus:claude#7')).toBe('otopus');
    expect(normalizeAgentMentionHandle('Claude Opus 5.5')).toBe('claude-opus-5-5');
    expect(normalizeAgentMentionHandle('gpt-5.5')).toBe('gpt-5-5');
    expect(normalizeAgentMentionHandle('qa.bot')).toBeNull();
    expect(normalizeAgentMentionHandle('Otopus')).toBe('otopus');
    expect(normalizeAgentMentionHandle('muno')).toBe('muno');
    expect(normalizeAgentMentionHandle('owner')).toBeNull();
    expect(normalizeAgentMentionHandle('all')).toBeNull();
    expect(normalizeAgentMentionHandle('pharos')).toBeNull();
  });

  it('normalizes orchestrator claims in @mentions, @assignee expansion, and recipientIncludes', () => {
    expect(
      resolveMentions('@otopus please patch mobile SVG', {
        author: 'owner',
        claimedBy: 'otopus:claude#7',
      }),
    ).toEqual({
      to: 'otopus',
      matchedHandles: ['otopus'],
      resolvedTargets: ['otopus'],
      unresolvedTokens: [],
    });

    expect(
      resolveMentions('@assignee check failing test', {
        author: 'owner',
        claimedBy: 'otopus:wo_a1b2',
      }),
    ).toEqual({
      to: 'otopus',
      matchedHandles: ['assignee'],
      resolvedTargets: ['otopus'],
      unresolvedTokens: [],
    });

    expect(
      resolveMentions('@muno @otopus pick this up', {
        author: 'owner',
        knownTargets: ['otopus:wo_1', 'muno'],
      }),
    ).toEqual({
      to: 'muno,otopus',
      matchedHandles: ['muno', 'otopus'],
      resolvedTargets: ['muno', 'otopus'],
      unresolvedTokens: [],
    });

    expect(recipientIncludes('otopus', 'otopus:wo_1', 'owner')).toBe(true);
    expect(recipientIncludes('otopus:wo_1', 'otopus', 'owner')).toBe(true);
    expect(recipientIncludes('otopus:codex#8', 'otopus:claude#7', 'owner')).toBe(false);
    expect(recipientIncludes('otopus:codex#8', 'otopus:codex#8', 'owner')).toBe(true);
    expect(recipientIncludes('build bot', 'build-bot', 'owner')).toBe(true);
    expect(recipientIncludes('build-bot', 'Build Bot', 'owner')).toBe(true);
    expect(recipientIncludes('claude code', 'claude-code:wo_1', 'owner')).toBe(true);
    expect(recipientIncludes('build bot', 'build-bot:claude#7', 'owner')).toBe(true);
    expect(recipientIncludes('build-bot:codex#8', 'build-bot:claude#7', 'owner')).toBe(false);
    expect(recipientIncludes('all', 'otopus:wo_1', 'otopus')).toBe(false);
    expect(recipientIncludes('all', 'otopus', 'otopus:wo_1')).toBe(false);
    expect(recipientIncludes('all', 'otopus', 'owner')).toBe(true);

    // Versioned mention token must not falsely prefix-match @gpt-5 when @gpt-5.5 is typed
    expect(
      resolveMentions('@gpt-5.5 check version', {
        author: 'owner',
        knownTargets: ['gpt-5', 'gpt-5.5'],
      }),
    ).toEqual({
      matchedHandles: [],
      resolvedTargets: [],
      unresolvedTokens: [],
    });
    expect(
      resolveMentions('@gpt-5-5 and @claude-opus-5-5 check version.', {
        author: 'owner',
        knownTargets: ['gpt-5.5', 'Claude Opus 5.5'],
      }),
    ).toEqual({
      to: 'gpt-5.5,claude opus 5.5',
      matchedHandles: ['gpt-5-5', 'claude-opus-5-5'],
      resolvedTargets: ['gpt-5.5', 'claude opus 5.5'],
      unresolvedTokens: [],
    });

    // Scoped author never echoes into own inbox via @reviewers or custom group
    expect(
      resolveMentions('@reviewers @team please inspect', {
        author: 'otopus:claude#7',
        reviewers: ['otopus', 'codex'],
        groups: [{ handle: 'team', label: 'Team', members: ['otopus', 'gemini'] }],
      }),
    ).toEqual({
      to: 'codex,gemini',
      matchedHandles: ['reviewers', 'team'],
      resolvedTargets: ['codex', 'gemini'],
      unresolvedTokens: [],
    });
  });
});
