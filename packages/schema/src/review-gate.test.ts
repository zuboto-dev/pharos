import { describe, expect, it } from 'vitest';
import { evaluateItemReviewGate } from './index.js';

describe('evaluateItemReviewGate', () => {
  it('returns not required and satisfied when a task has no reviewers', () => {
    const gate = evaluateItemReviewGate({});
    expect(gate.required).toBe(false);
    expect(gate.satisfied).toBe(true);
    expect(gate.policy).toBe('any');
    expect(gate.confirmedReviewers).toEqual([]);
    expect(gate.pendingReviewers).toEqual([]);
  });

  it('defaults to "any" policy: 1 matching confirmation satisfies multi-reviewer tasks', () => {
    const gate = evaluateItemReviewGate({
      reviewers: ['Claude', 'Codex', 'owner'],
      reviewConfirmations: [
        { reviewer: 'claude', confirmedAt: '2026-12-16T10:00:00.000Z', note: 'Verified tests' },
      ],
    });
    expect(gate.required).toBe(true);
    expect(gate.policy).toBe('any');
    expect(gate.satisfied).toBe(true);
    expect(gate.confirmedReviewers).toEqual(['Claude']);
    expect(gate.pendingReviewers).toEqual(['Codex', 'owner']);
    expect(gate.confirmations).toEqual([
      { reviewer: 'Claude', confirmedAt: '2026-12-16T10:00:00.000Z', note: 'Verified tests' },
    ]);
  });

  it('enforces "all" policy: stays unsatisfied until every listed reviewer confirms', () => {
    const partial = evaluateItemReviewGate({
      reviewers: ['Claude', 'owner'],
      reviewPolicy: 'all',
      reviewConfirmations: [{ reviewer: 'Claude', confirmedAt: '2026-12-16T10:00:00.000Z' }],
    });
    expect(partial.satisfied).toBe(false);
    expect(partial.confirmedReviewers).toEqual(['Claude']);
    expect(partial.pendingReviewers).toEqual(['owner']);

    const complete = evaluateItemReviewGate({
      reviewers: ['Claude', 'owner'],
      reviewPolicy: 'all',
      reviewConfirmations: [
        { reviewer: 'Claude', confirmedAt: '2026-12-16T10:00:00.000Z' },
        { reviewer: 'OWNER', confirmedAt: '2026-12-16T10:05:00.000Z' },
      ],
    });
    expect(complete.satisfied).toBe(true);
    expect(complete.confirmedReviewers).toEqual(['Claude', 'owner']);
    expect(complete.pendingReviewers).toEqual([]);
  });

  it('ignores confirmations from reviewers no longer listed and deduplicates reviewers case-insensitively', () => {
    const gate = evaluateItemReviewGate({
      reviewers: ['Claude', 'claude', 'Codex'],
      reviewPolicy: 'any',
      reviewConfirmations: [{ reviewer: 'Gemini', confirmedAt: '2026-12-16T10:00:00.000Z' }],
    });
    expect(gate.reviewers).toEqual(['Claude', 'Codex']);
    expect(gate.satisfied).toBe(false);
    expect(gate.confirmations).toEqual([]);
    expect(gate.pendingReviewers).toEqual(['Claude', 'Codex']);
  });
});
