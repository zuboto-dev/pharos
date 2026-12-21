import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';

const tempDirs: string[] = [];

function createTempStore(): PharosStore {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-agent-id-'));
  tempDirs.push(dir);
  return new PharosStore(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('workspace agent mentions, orchestrator claims, and inbox ownership', () => {
  it('resolves workspace @otopus and @muno mentions across projects and surfaces without leaking people', () => {
    const store = createTempStore();
    try {
      // Project A: Otopus claims a task with an opaque work-order ID and Muno comments on it
      store.upsertProgress({
        project: {
          id: 'prj_otopus',
          name: 'Otopus',
          category: 'Product',
          summary: 'Orchestrator runtime',
          goal: 'Run smoothly',
        },
        stages: [{ id: 'stg_o1', title: 'M1', order: 0, status: 'active', summary: 'Core' }],
        items: [
          {
            id: 'itm_o1',
            stageId: 'stg_o1',
            title: 'Run work order',
            kind: 'action',
            status: 'open',
            summary: 'Background run',
            doneWhen: 'Tests pass',
            claim: { agent: 'otopus:wo_a1b2c3' },
            reviewers: ['codex'],
          },
        ],
      });
      // A handoff can change the assignee while the original worker still holds its claim.
      store.upsertProgress({
        project: { id: 'prj_otopus' },
        items: [
          {
            id: 'itm_o1',
            title: 'Run work order',
            kind: 'action',
            status: 'in_progress',
            summary: 'Background run',
            assignee: 'Alex Rivera',
          },
        ],
        comments: [{ itemId: 'itm_o1', author: 'muno', to: 'owner', body: 'Merge brief is ready.' }],
      });

      // Project B: brand-new project with no otopus/muno activity yet
      store.upsertProgress({
        project: {
          id: 'prj_other',
          name: 'Pharos Product',
          category: 'Product',
          summary: 'Workspace viewer',
          goal: 'Ship v0.4.2',
        },
        stages: [{ id: 'stg_p1', title: 'M8', order: 0, status: 'active', summary: 'Polish' }],
        items: [
          {
            id: 'itm_p1',
            stageId: 'stg_p1',
            title: 'Unclaimed UI task',
            kind: 'action',
            status: 'open',
            summary: 'Polish mentions',
            doneWhen: 'Mentions work',
            reviewers: ['claude'],
          },
        ],
      });
      const { document } = store.publishDocument({
        id: 'doc_p1',
        projectId: 'prj_other',
        topic: 'Visual Proof',
        title: 'Merge Brief',
        summary: 'Preview changes',
        takeaway: 'Preview ready for check.',
        certainty: 'confirmed',
        html: '<main class="page pharos-editorial"><h1>Preview ready</h1><p class="lead">One line.</p><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Change</div></div></div></main>',
        relatedItemIds: ['itm_p1'],
      });
      const decision = store.askDecision({
        projectId: 'prj_other',
        documentId: document.id,
        title: 'Merge preview?',
        context: 'Choose whether to merge now.',
        options: [
          { id: 'merge', label: 'Merge', summary: 'Land branch', recommended: true },
          { id: 'hold', label: 'Hold', summary: 'Keep open' },
        ],
      });

      // Owner tags @otopus and @muno on an unclaimed task, a report, and a decision in Project B
      const itemCmt = store.addItemComment('itm_p1', { body: '@otopus pick this up next' });
      expect(itemCmt.comment.to).toBe('otopus');

      const docCmt = store.addDocumentComment(document.id, { body: '@muno fix mobile chart spacing' });
      expect(docCmt.comment.to).toBe('muno');

      const decCmt = store.addDecisionComment(decision.id, { body: '@otopus @codex re-check edge case' });
      expect(decCmt.comment.to).toBe('otopus,codex');

      // Plain human name ("Alex Rivera") from Project A must NOT leak into Project B mentions
      const leakedHuman = store.addItemComment('itm_p1', { body: '@alex-rivera fyi' });
      expect(leakedHuman.comment.to).toBeUndefined();

      // @assignee on Otopus-claimed item in Project A normalizes to "otopus" (not raw otopus:wo_a1b2c3)
      const assigneeCmt = store.addItemComment('itm_o1', { body: '@assignee please rerun tests' });
      expect(assigneeCmt.comment.to).toBe('alex rivera,otopus');

      // Otopus inbox (by base handle OR scoped run ID) receives its addressed notes
      const otopusInbox = store.listInbox({ forAgent: 'otopus' });
      expect(otopusInbox.notes.map((n) => n.id)).toEqual(
        expect.arrayContaining([itemCmt.comment.id, decCmt.comment.id, assigneeCmt.comment.id]),
      );
      const scopedInbox = store.listInbox({ forAgent: 'otopus:wo_a1b2c3' });
      expect(scopedInbox.notes.map((n) => n.id)).toContain(itemCmt.comment.id);
    } finally {
      store.close();
    }
  });

  it('preserves linked claims and adds a decisionId only to unambiguous document notes', () => {
    const store = createTempStore();
    try {
      store.upsertProgress({
        project: {
          id: 'prj_comm',
          name: 'Comm Test',
          category: 'Product',
          summary: 'Test',
          goal: 'Test',
        },
        stages: [{ id: 'stg_1', title: 'S1', order: 0, status: 'active', summary: 'Active' }],
        items: [
          {
            id: 'itm_run',
            stageId: 'stg_1',
            title: 'Otopus branch task',
            kind: 'action',
            status: 'in_progress',
            summary: 'Running under Otopus',
            doneWhen: 'Merged',
            reviewers: ['codex'],
            claim: { agent: 'otopus:claude#7' },
          },
        ],
      });

      const { document } = store.publishDocument({
        id: 'doc_merge',
        projectId: 'prj_comm',
        topic: 'Merge Briefs',
        title: 'Branch Merge Brief',
        summary: 'Summary',
        takeaway: 'Ready to inspect.',
        certainty: 'confirmed',
        html: '<main class="page pharos-editorial"><h1>Branch ready</h1><p class="lead">Summary.</p><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Files</div></div></div></main>',
        relatedItemIds: ['itm_run'],
      });
      const ask = (title: string) =>
        store.askDecision({
          projectId: 'prj_comm',
          documentId: document.id,
          title,
          context: 'Approve merge?',
          options: [
            { id: 'yes', label: 'Merge', summary: 'Merge now', recommended: true },
            { id: 'no', label: 'Hold', summary: 'Wait' },
          ],
        });

      const cTask = store.addItemComment('itm_run', { body: '@claude tweak copy' });
      const cDoc = store.addDocumentComment(document.id, { body: '@claude fix mobile SVG' });
      const documentNote = () => {
        const { notes } = store.listInbox({ forAgent: 'claude', includeResolved: true });
        const matches = notes.filter((note) => note.id === cDoc.comment.id);
        expect(matches).toHaveLength(1);
        return matches[0]!;
      };
      expect(documentNote()).not.toHaveProperty('decisionId');
      const decision = ask('Merge branch?');
      const cDec = store.addDecisionComment(decision.id, { body: '@claude wait on chart fix' });

      const claudeInbox = store.listInbox({ forAgent: 'claude' });
      const byId = new Map(claudeInbox.notes.map((n) => [n.id, n]));

      expect(byId.get(cTask.comment.id)).toMatchObject({
        targetKind: 'item',
        claimedBy: 'otopus:claude#7',
      });
      expect(byId.get(cDoc.comment.id)).toMatchObject({
        targetKind: 'document',
        targetId: document.id,
        decisionId: decision.id,
        claimedBy: 'otopus:claude#7',
        relatedItemId: 'itm_run',
      });
      expect(byId.get(cDec.comment.id)).toMatchObject({
        targetKind: 'decision',
        claimedBy: 'otopus:claude#7',
        relatedItemId: 'itm_run',
      });
      expect(claudeInbox.openNoteCount).toBe(3);
      expect(store.listInbox({ forAgent: 'claude', readyScope: 'claimable' })).toEqual(claudeInbox);
      expect(byId.get(cTask.comment.id)).not.toHaveProperty('decisionId');
      expect(byId.get(cDec.comment.id)).not.toHaveProperty('decisionId');

      const second = ask('Publish release?');
      expect(documentNote()).not.toHaveProperty('decisionId');
      const third = ask('Announce change?');
      expect(documentNote()).not.toHaveProperty('decisionId');
      store.deferDecision(second.id, {});
      store.answerDecision(decision.id, { chosenOptionId: 'yes' });
      expect(documentNote().decisionId).toBe(third.id);
      store.declineDecision(third.id, {});
      expect(documentNote()).not.toHaveProperty('decisionId');
    } finally {
      store.close();
    }
  });

  it('normalizes orchestrator runner claims in needsReview and confirmReview self-approval checks', () => {
    const store = createTempStore();
    try {
      store.upsertProgress({
        project: {
          id: 'prj_rev',
          name: 'Review Guard',
          category: 'Product',
          summary: 'Test',
          goal: 'Test',
        },
        stages: [{ id: 'stg_r1', title: 'R1', order: 0, status: 'active', summary: 'Active' }],
        items: [
          {
            id: 'itm_antigrav',
            stageId: 'stg_r1',
            title: 'Antigravity orchestrator task',
            kind: 'action',
            status: 'open',
            summary: 'Task',
            doneWhen: 'Done',
            reviewers: ['codex'],
          },
          {
            id: 'itm_claude_only',
            stageId: 'stg_r1',
            title: 'Claude reviewed task',
            kind: 'action',
            status: 'open',
            summary: 'Task',
            doneWhen: 'Done',
            reviewers: ['claude'],
          },
          {
            id: 'itm_opaque',
            stageId: 'stg_r1',
            title: 'Opaque work-order task',
            kind: 'action',
            status: 'open',
            summary: 'Task',
            doneWhen: 'Done',
            reviewers: ['claude', 'codex'],
          },
        ],
      });

      // 1. Otopus claiming with claude runner cannot claim a task whose reviewer is claude
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_rev' },
          items: [
            {
              id: 'itm_claude_only',
              title: 'Claude reviewed task',
              kind: 'action',
              status: 'in_progress',
              summary: 'Task',
              claim: { agent: 'otopus:claude#7' },
            },
          ],
        }),
      ).toThrow(/cannot list active claimant/i);

      // 2. Otopus claiming with opaque order ID succeeds on claude/codex reviewed task
      store.upsertProgress({
        project: { id: 'prj_rev' },
        items: [
          {
            id: 'itm_opaque',
            title: 'Opaque work-order task',
            kind: 'action',
            status: 'in_progress',
            summary: 'Task',
            claim: { agent: 'otopus:wo_999' },
          },
        ],
      });
      expect(store.listInbox({ forAgent: 'codex' }).needsReview?.map((r) => r.id)).toContain('itm_opaque');

      // 3. Task claimed by otopus:antigravity#12 with reviewers [codex]
      store.upsertProgress({
        project: { id: 'prj_rev' },
        items: [
          {
            id: 'itm_antigrav',
            title: 'Antigravity orchestrator task',
            kind: 'action',
            status: 'in_progress',
            summary: 'Task',
            claim: { agent: 'otopus:antigravity#12' },
          },
        ],
      });
      // Adding gemini as reviewer while claimed by otopus:antigravity#12 is rejected
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_rev' },
          items: [
            {
              id: 'itm_antigrav',
              title: 'Antigravity orchestrator task',
              kind: 'action',
              status: 'in_progress',
              summary: 'Task',
              reviewers: ['gemini', 'codex'],
            },
          ],
        }),
      ).toThrow(/cannot list active claimant/i);

      // Even if a pre-existing DB row had gemini listed alongside codex while claimed by otopus:antigravity#12,
      // list_inbox excludes gemini from needsReview AND confirmReview rejects gemini self-approval!
      const rawDb = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
      rawDb
        .prepare('UPDATE items SET reviewers_json = ? WHERE id = ?')
        .run(JSON.stringify(['gemini', 'codex']), 'itm_antigrav');

      expect(store.listInbox({ forAgent: 'gemini' }).needsReview?.map((r) => r.id) ?? []).not.toContain('itm_antigrav');
      expect(store.listInbox({ forAgent: 'codex' }).needsReview?.map((r) => r.id)).toContain('itm_antigrav');

      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_rev' },
          items: [
            {
              id: 'itm_antigrav',
              title: 'Antigravity orchestrator task',
              kind: 'action',
              status: 'in_progress',
              summary: 'Task',
              confirmReview: { reviewer: 'gemini', note: 'Attempted self-confirm' },
            },
          ],
        }),
      ).toThrow(/cannot confirm their own review/i);

      // Codex (independent cross-vendor reviewer) CAN confirm review cleanly
      store.upsertProgress({
        project: { id: 'prj_rev' },
        items: [
          {
            id: 'itm_antigrav',
            title: 'Antigravity orchestrator task',
            kind: 'action',
            status: 'done',
            summary: 'Task',
            confirmReview: { reviewer: 'codex', note: 'Independent review passed' },
          },
        ],
      });
    } finally {
      store.close();
    }
  });

  it('keeps needsReview aligned with evaluateItemReviewGate, omits ambiguous multi-claim doc ownership, and avoids leaking human names', () => {
    const store = createTempStore();
    try {
      store.upsertProgress({
        project: { id: 'prj_a', name: 'Project A', category: 'Product', summary: 'A', goal: 'A' },
        stages: [{ id: 'stg_a', title: 'S1', order: 0, status: 'active', summary: 'Active' }],
        items: [
          {
            id: 'itm_all_rev',
            stageId: 'stg_a',
            title: 'All-policy task awaiting otopus after claude confirms',
            kind: 'action',
            status: 'in_progress',
            summary: 'Needs both reviewers',
            doneWhen: 'Both confirm',
            assignee: 'gemini',
            reviewers: ['otopus', 'claude'],
            reviewPolicy: 'all',
          },
          {
            id: 'itm_human_claude',
            stageId: 'stg_a',
            title: 'Human review by Claude Martin',
            kind: 'action',
            status: 'open',
            summary: 'Human reviewer',
            doneWhen: 'Signed off',
            assignee: 'Claude Martin',
            reviewers: ['codex'],
          },
          {
            id: 'itm_build_bot',
            stageId: 'stg_a',
            title: 'Build Bot job',
            kind: 'action',
            status: 'open',
            summary: 'CI check',
            doneWhen: 'Green',
            assignee: 'Build Bot',
            reviewers: ['codex'],
          },
        ],
      });

      // Claude confirms on the all-policy task; otopus is still pending
      store.upsertProgress({
        project: { id: 'prj_a' },
        items: [
          {
            id: 'itm_all_rev',
            title: 'All-policy task awaiting otopus after claude confirms',
            kind: 'action',
            status: 'in_progress',
            summary: 'Needs both reviewers',
            confirmReview: { reviewer: 'claude' },
          },
        ],
      });

      // Scoped Otopus run MUST still see itm_all_rev in needsReview because "otopus" is still pending
      expect(store.listInbox({ forAgent: 'otopus' }).needsReview?.map((r) => r.id)).toContain('itm_all_rev');
      expect(store.listInbox({ forAgent: 'otopus:claude#7' }).needsReview?.map((r) => r.id)).toContain('itm_all_rev');

      // Project B tests cross-project mention resolution & multi-claim document ambiguity
      store.upsertProgress({
        project: { id: 'prj_b', name: 'Project B', category: 'Product', summary: 'B', goal: 'B' },
        stages: [{ id: 'stg_b', title: 'S1', order: 0, status: 'active', summary: 'Active' }],
        items: [
          {
            id: 'itm_b1',
            stageId: 'stg_b',
            title: 'Claimed by Atlas',
            kind: 'action',
            status: 'in_progress',
            summary: 'Task 1',
            doneWhen: 'Done',
            reviewers: ['codex'],
            claim: { agent: 'atlas:claude#7' },
          },
          {
            id: 'itm_b2',
            stageId: 'stg_b',
            title: 'Claimed by Otopus',
            kind: 'action',
            status: 'in_progress',
            summary: 'Task 2',
            doneWhen: 'Done',
            reviewers: ['gemini'],
            claim: { agent: 'otopus:codex#2' },
          },
        ],
      });

      // "Claude Martin" (human in Project A) must NOT resolve in Project B; "Build Bot" (agent) DOES resolve to "build bot"
      expect(store.addItemComment('itm_b1', { body: '@claude-martin fyi' }).comment.to).toBeUndefined();
      const botCmt = store.addItemComment('itm_b1', { body: '@build-bot rerun ci' });
      expect(botCmt.comment.to).toBe('build bot');
      expect(store.listInbox({ forAgent: 'Build Bot' }).notes.map((n) => n.id)).toContain(botCmt.comment.id);

      // Shared document linked to 2 differently-claimed tasks must omit singular claimedBy / relatedItemId
      const { document: sharedDoc } = store.publishDocument({
        id: 'doc_shared_ambig',
        projectId: 'prj_b',
        topic: 'Architecture',
        title: 'Shared Doc',
        summary: 'Shared by two tasks',
        takeaway: 'Shared context.',
        certainty: 'confirmed',
        html: '<main class="page pharos-editorial"><h1>Shared context</h1><p class="lead">One line.</p><div class="kpis"><div class="kpi"><div class="val">2</div><div class="lab">Tasks</div></div></div></main>',
        relatedItemIds: ['itm_b1', 'itm_b2'],
      });
      const sharedCmt = store.addDocumentComment(sharedDoc.id, { body: '@codex check shared doc' });
      const sharedNote = store.listInbox({ forAgent: 'codex' }).notes.find((n) => n.id === sharedCmt.comment.id)!;
      expect(sharedNote.claimedBy).toBeUndefined();
      expect(sharedNote.relatedItemId).toBeUndefined();

      // 4. Claude-claimed task reviewed by otopus MUST NOT appear in otopus:claude#7's review queue
      store.upsertProgress({
        project: { id: 'prj_b' },
        items: [
          {
            id: 'itm_claude_for_otopus',
            stageId: 'stg_b',
            title: 'Claude task reviewed by Otopus',
            kind: 'action',
            status: 'in_progress',
            summary: 'Built by Claude',
            doneWhen: 'Reviewed',
            assignee: 'claude',
            reviewers: ['otopus'],
            claim: { agent: 'claude' },
          },
          {
            id: 'itm_scoped_reviewer',
            stageId: 'stg_b',
            title: 'Task reviewed by scoped Otopus run',
            kind: 'action',
            status: 'in_progress',
            summary: 'Built by Gemini',
            doneWhen: 'Reviewed',
            assignee: 'gemini',
            reviewers: ['otopus:codex#8'],
            claim: { agent: 'gemini' },
          },
        ],
      });
      expect(store.listInbox({ forAgent: 'otopus:claude#7' }).needsReview?.map((r) => r.id) ?? []).not.toContain(
        'itm_claude_for_otopus',
      );
      expect(store.listInbox({ forAgent: 'otopus:codex#8' }).needsReview?.map((r) => r.id)).toContain(
        'itm_claude_for_otopus',
      );

      // 5. @otopus follow-up for scoped reviewer otopus:codex#8 counts in BOTH global and scoped queues,
      //    while explicit follow-up to otopus:codex#8 on a done otopus-reviewed task does NOT leak to otopus:claude#7
      store.addItemComment('itm_scoped_reviewer', { body: '@otopus follow up on review' });
      const globalRow = store.listInbox().needsReview?.find((r) => r.id === 'itm_scoped_reviewer')!;
      const scopedRow = store
        .listInbox({ forAgent: 'otopus:codex#8' })
        .needsReview?.find((r) => r.id === 'itm_scoped_reviewer')!;
      expect(globalRow.openReviewNoteCount).toBe(1);
      expect(scopedRow.openReviewNoteCount).toBe(1);

      store.upsertProgress({
        project: { id: 'prj_b' },
        items: [
          {
            id: 'itm_done_sibling',
            stageId: 'stg_b',
            title: 'Done task reviewed by Otopus with sibling follow-up',
            kind: 'action',
            status: 'in_progress',
            summary: 'Done after otopus review',
            doneWhen: 'Done',
            assignee: 'gemini',
            reviewers: ['otopus'],
          },
        ],
      });
      store.upsertProgress({
        project: { id: 'prj_b' },
        items: [
          {
            id: 'itm_done_sibling',
            title: 'Done task reviewed by Otopus with sibling follow-up',
            kind: 'action',
            status: 'done',
            summary: 'Done after otopus review',
            confirmReview: { reviewer: 'otopus' },
          },
        ],
      });
      store.addItemComment('itm_done_sibling', { body: 'Follow up for codex run only', to: 'otopus:codex#8' });
      expect(store.listInbox({ forAgent: 'otopus:claude#7' }).needsReview?.map((r) => r.id) ?? []).not.toContain(
        'itm_done_sibling',
      );
      expect(store.listInbox({ forAgent: 'otopus:codex#8' }).needsReview?.map((r) => r.id)).toContain(
        'itm_done_sibling',
      );

      // Build Bot / build-bot / build-bot:claude#7 receive handoffs and review rows consistently
      expect(store.listInbox({ forAgent: 'build-bot:claude#7' }).notes.map((n) => n.id)).toContain(botCmt.comment.id);
      store.upsertProgress({
        project: { id: 'prj_b' },
        items: [
          {
            id: 'itm_bot_rev',
            stageId: 'stg_b',
            title: 'Task reviewed by Build Bot',
            kind: 'action',
            status: 'in_progress',
            summary: 'Check CI',
            doneWhen: 'Verified',
            assignee: 'gemini',
            reviewers: ['Build Bot'],
          },
        ],
      });
      expect(store.listInbox({ forAgent: 'build-bot' }).needsReview?.map((r) => r.id)).toContain('itm_bot_rev');

      // Self-authored alias note (author "build-bot" -> to "build bot") must not reopen a done task in needsReview
      store.upsertProgress({
        project: { id: 'prj_b' },
        items: [
          {
            id: 'itm_bot_rev',
            title: 'Task reviewed by Build Bot',
            kind: 'action',
            status: 'done',
            summary: 'Check CI',
            confirmReview: { reviewer: 'Build Bot' },
          },
        ],
      });
      store.addItemComment('itm_bot_rev', { body: '@build-bot review complete' }, 'build-bot');
      for (const caller of [undefined, 'Build Bot', 'build-bot', 'build-bot:claude#7']) {
        const ids = store.listInbox(caller ? { forAgent: caller } : undefined).needsReview?.map((r) => r.id) ?? [];
        expect(ids).not.toContain('itm_bot_rev');
      }

      // 6. Fail-closed self-review guard blocks device-tagged / vendor-prefixed claims from confirming as own vendor
      store.upsertProgress({
        project: { id: 'prj_b' },
        items: [
          {
            id: 'itm_laptop_claude',
            stageId: 'stg_b',
            title: 'Laptop Claude run',
            kind: 'action',
            status: 'open',
            summary: 'Task',
            doneWhen: 'Done',
            reviewers: ['claude'],
          },
        ],
      });
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_b' },
          items: [
            {
              id: 'itm_laptop_claude',
              title: 'Laptop Claude run',
              kind: 'action',
              status: 'in_progress',
              summary: 'Task',
              claim: { agent: 'Claude Code (laptop)' },
            },
          ],
        }),
      ).toThrow(/cannot list active claimant/i);
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_b' },
          items: [
            {
              id: 'itm_laptop_claude',
              title: 'Laptop Claude run',
              kind: 'action',
              status: 'in_progress',
              summary: 'Task',
              claim: { agent: 'claude-code:wo_1' },
            },
          ],
        }),
      ).toThrow(/cannot list active claimant/i);
    } finally {
      store.close();
    }
  });
});
