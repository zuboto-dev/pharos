import { describe, expect, it } from 'vitest';
import {
  MentionGroupSchema,
  UpdateMentionGroupsInputSchema,
  extractMentionTokens,
  findMentionTokenSpans,
  isRecipientForOwner,
  isRecipientOwnerOnly,
  parseRecipientTargets,
  recipientIncludes,
  resolveMentions,
} from './mentions.js';

describe('comment @tag mentions and custom mention groups', () => {
  it('extracts @handles cleanly while ignoring emails, scoped packages, and code spans', () => {
    expect(extractMentionTokens('Plain note without tags')).toEqual([]);
    expect(extractMentionTokens('@claude please check with @codex and (@gemini).')).toEqual([
      'claude',
      'codex',
      'gemini',
    ]);
    expect(
      extractMentionTokens(
        'Email pharos@zuboto.com about @pharos/schema and `@claude` or ``@gemini`` or ``foo ` @codex ` bar`` or\n```\n@codex\n```\nand\n~~~\n@claude\n~~~\nthen ping @backend-team!',
      ),
    ).toEqual(['backend-team']);
    // Unmatched literal backtick does not mask following mentions
    expect(extractMentionTokens("it`s ready @codex")).toEqual(['codex']);
    // Shared span tokenizer preserves exact indices matching raw text (even after emoji in code spans)
    const text = 'Check ``🚀 @claude`` then @Codex and @gemini.';
    const spans = findMentionTokenSpans(text);
    expect(spans).toEqual([
      { token: 'codex', raw: '@Codex', start: 26, end: 32 },
      { token: 'gemini', raw: '@gemini', start: 37, end: 44 },
    ]);
  });

  it('resolves built-in groups (@all, @reviewers, @assignee), custom groups, and plain untagged notes', () => {
    const groups = [{ handle: 'backend', label: 'Backend', members: ['Claude', 'Codex'] }];

    // Untagged comment -> plain note (to: undefined)
    expect(resolveMentions('Just noting context for later.', { author: 'owner', groups })).toEqual({
      matchedHandles: [],
      resolvedTargets: [],
      unresolvedTokens: [],
    });

    // Multi-agent mentions -> comma-separated targets
    expect(resolveMentions('@claude @codex verify migration', { author: 'owner', groups })).toEqual({
      to: 'claude,codex',
      matchedHandles: ['claude', 'codex'],
      resolvedTargets: ['claude', 'codex'],
      unresolvedTokens: [],
    });

    // Built-in @reviewers excludes author ("owner") so owner never self-pings
    expect(
      resolveMentions('@reviewers ready for final sign-off', {
        author: 'owner',
        reviewers: ['Claude', 'Codex', 'owner'],
        groups,
      }),
    ).toEqual({
      to: 'claude,codex',
      matchedHandles: ['reviewers'],
      resolvedTargets: ['claude', 'codex'],
      unresolvedTokens: [],
    });

    // Built-in @assignee expands assignee + active claimant
    expect(
      resolveMentions('@assignee can you check logs?', {
        author: 'owner',
        assignee: 'Gemini',
        groups,
      }),
    ).toEqual({
      to: 'gemini',
      matchedHandles: ['assignee'],
      resolvedTargets: ['gemini'],
      unresolvedTokens: [],
    });

    // Custom group expands members; combining with @all collapses to "all"
    expect(resolveMentions('@backend please deploy', { author: 'owner', groups })).toEqual({
      to: 'claude,codex',
      matchedHandles: ['backend'],
      resolvedTargets: ['claude', 'codex'],
      unresolvedTokens: [],
    });
    expect(resolveMentions('@backend and @all fyi', { author: 'owner', groups })).toEqual({
      to: 'all',
      matchedHandles: ['backend', 'all'],
      resolvedTargets: ['all'],
      unresolvedTokens: [],
    });

    // Agent tagging @owner resolves to "owner"
    expect(resolveMentions('@owner ready for approval', { author: 'claude', groups })).toEqual({
      to: 'owner',
      matchedHandles: ['owner'],
      resolvedTargets: ['owner'],
      unresolvedTokens: [],
    });
  });

  it('supports multi-recipient matching for list_inbox and owner checks', () => {
    expect(parseRecipientTargets('Claude, codex , claude')).toEqual(['claude', 'codex']);
    expect(recipientIncludes('claude,codex', 'codex', 'owner')).toBe(true);
    expect(recipientIncludes('claude,codex', 'gemini', 'owner')).toBe(false);
    expect(recipientIncludes('all', 'gemini', 'claude')).toBe(true);
    expect(recipientIncludes('all', 'claude', 'claude')).toBe(false);
    expect(isRecipientForOwner('claude,owner', 'claude')).toBe(true);
    expect(isRecipientForOwner('claude,codex', 'claude')).toBe(false);
    expect(isRecipientForOwner('all', 'claude')).toBe(true);
    expect(isRecipientForOwner('all', 'owner')).toBe(false);
    expect(isRecipientForOwner(undefined, 'claude')).toBe(false);
    // Owner-only helper distinguishes exclusive owner notes from mixed / broadcast handoffs
    expect(isRecipientOwnerOnly('owner', 'claude')).toBe(true);
    expect(isRecipientOwnerOnly('owner', 'owner')).toBe(false);
    expect(isRecipientOwnerOnly('owner,codex', 'claude')).toBe(false);
    expect(isRecipientOwnerOnly('all', 'claude')).toBe(false);
    expect(isRecipientOwnerOnly(undefined, 'claude')).toBe(false);
  });

  it('rejects reserved handles and duplicate group handles in validation', () => {
    expect(
      MentionGroupSchema.safeParse({ handle: 'reviewers', label: 'Reviewers', members: ['claude'] })
        .success,
    ).toBe(false);
    expect(
      MentionGroupSchema.safeParse({ handle: 'backend', label: 'Backend', members: ['claude'] })
        .success,
    ).toBe(true);
    expect(
      UpdateMentionGroupsInputSchema.safeParse({
        groups: [
          { handle: 'backend', label: 'Backend', members: ['claude'] },
          { handle: 'backend', label: 'Duplicate', members: ['codex'] },
        ],
      }).success,
    ).toBe(false);
  });
});
