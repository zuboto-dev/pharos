import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { PHAROS_MCP_INSTRUCTIONS } from './mcp.js';
import { PHAROS_AGENT_RULES } from './setup.js';

const tempDirs: string[] = [];

function makeDb(): PharosStore {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-cmt-guide-'));
  tempDirs.push(dir);
  return new PharosStore(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('Concise comment guidance & non-blocking length warnings', () => {
  it('omits commentWarnings for short comments and emits a non-blocking hint for lengthy comments', () => {
    const db = makeDb();
    try {
      const created = db.upsertProgress({
        project: { id: 'prj_cmt_test', name: 'Comment Guidance Test', summary: 'Test project' },
        stages: [{ id: 'stg_1', title: 'Phase 1', order: 1, status: 'active', summary: 'Work' }],
        items: [
          {
            id: 'itm_1',
            stageId: 'stg_1',
            title: 'Verify guardrails',
            kind: 'action',
            status: 'open',
            summary: 'Check table guardrails.',
            doneWhen: 'Tests pass.',
            reviewers: ['codex'],
          },
        ],
        comments: [
          {
            itemId: 'itm_1',
            author: 'gemini',
            to: 'codex',
            body: 'Ready for review — see [Guardrail Breakdown](doc_example) for details.',
          },
        ],
      });
      expect(created.commentIds).toHaveLength(1);
      expect(created.commentWarnings).toBeUndefined();

      const rawIdComment = db.upsertProgress({
        project: { id: 'prj_cmt_test' },
        comments: [
          {
            itemId: 'itm_1',
            author: 'gemini',
            to: 'owner',
            body: 'Uploaded file_clip_1 and updated doc_example.',
          },
        ],
      });
      expect(rawIdComment.commentIds).toHaveLength(1);
      expect(rawIdComment.commentWarnings).toHaveLength(1);
      expect(rawIdComment.commentWarnings![0]).toMatch(/human-readable titles/i);
      expect(rawIdComment.commentWarnings![0]).toMatch(/file_clip_1/);

      const lengthy = db.upsertProgress({
        project: { id: 'prj_cmt_test' },
        comments: [
          {
            itemId: 'itm_1',
            author: 'gemini',
            to: 'codex',
            body: 'Detailed finding: '.repeat(25),
          },
        ],
      });
      expect(lengthy.commentIds).toHaveLength(1);
      expect(lengthy.commentWarnings).toHaveLength(1);
      expect(lengthy.commentWarnings![0]).toMatch(/publish_document/);
      expect(lengthy.commentWarnings![0]).toMatch(/attach_file/);
    } finally {
      db.close();
    }
  });

  it('persists requiresAck cleanly on task, report, and decision comments', () => {
    const db = makeDb();
    try {
      db.upsertProgress({
        project: { id: 'prj_ack_test', name: 'Ack Test', summary: 'Check requiresAck' },
        stages: [{ id: 'stg_ack', title: 'Phase 1', order: 1, status: 'active', summary: 'Work' }],
        items: [
          {
            id: 'itm_ack',
            stageId: 'stg_ack',
            title: 'Confirm permit cutoff',
            kind: 'action',
            status: 'open',
            summary: 'Check cutoff.',
            doneWhen: 'Confirmed.',
            reviewers: ['codex'],
          },
        ],
      });
      db.publishDocument({
        id: 'doc_ack',
        projectId: 'prj_ack_test',
        topic: 'Reviews',
        title: 'Cutoff Brief',
        summary: 'Summary.',
        takeaway: 'Cutoff is Friday.',
        html: '<main class="page pharos-editorial"><h1>Cutoff is Friday</h1><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Cutoff</div></div></div></main>',
      });
      db.askDecision({
        id: 'dec_ack',
        projectId: 'prj_ack_test',
        title: 'Filing Date',
        context: 'Choose date.',
        options: [
          { id: 'a', label: 'Friday', summary: 'Earlier' },
          { id: 'b', label: 'Monday', summary: 'Later' },
        ],
      });

      db.upsertProgress({
        project: { id: 'prj_ack_test' },
        comments: [
          { itemId: 'itm_ack', author: 'gemini', to: 'owner', body: 'Passive FYI update.' },
          { itemId: 'itm_ack', author: 'gemini', to: 'owner', body: 'Please confirm cutoff.', requiresAck: true },
          { documentId: 'doc_ack', author: 'claude', to: 'owner', body: 'Please check section 2.', requiresAck: true },
          { decisionId: 'dec_ack', author: 'codex', to: 'owner', body: 'Note added.', requiresAck: true },
        ],
      });

      const snap = db.getProjectSnapshot('prj_ack_test');
      const taskComments = snap.items.find((i) => i.id === 'itm_ack')!.comments!;
      expect(taskComments[0]!.requiresAck).toBeUndefined();
      expect(taskComments[1]!.requiresAck).toBe(true);
      expect(snap.documents.find((d) => d.id === 'doc_ack')!.comments![0]!.requiresAck).toBe(true);
      expect(snap.decisions.find((d) => d.id === 'dec_ack')!.comments![0]!.requiresAck).toBe(true);
    } finally {
      db.close();
    }
  });

  it('documents affirmative proactive orientation, tracking, delivery, non-negated trivial-work exemption, concise comments, and human-readable titles across MCP instructions and agent rules', () => {
    // Strip the introductory tool-list sentence from PHAROS_AGENT_RULES so assertions verify
    // actual behavioral clauses rather than the opening tool inventory.
    const rulesBehaviorOnly = PHAROS_AGENT_RULES.slice(
      PHAROS_AGENT_RULES.indexOf('## Use Pharos Proactively'),
    );
    const NEGATION = '(?:do not|don\'t|never|must not|should not)';
    for (const guidance of [PHAROS_MCP_INSTRUCTIONS, rulesBehaviorOnly]) {
      // Substantive multi-step work + affirmative session-start orientation tools in the same clause
      expect(guidance).toMatch(/substantive multi-step work/i);
      expect(guidance).toMatch(/session start[^\n]*\bcall(?:ing)?\b[^\n]*list_projects[^\n]*list_inbox/i);
      expect(guidance).toMatch(
        /(?:call|calling)[^\n.;]*project_snapshot[^\n.;]*(?:stages|topics|IDs|anchored)/i,
      );
      expect(guidance).not.toMatch(
        new RegExp(`\\b${NEGATION}\\s+(?:use Pharos proactively|orient|call(?:ing)?\\s+\`?(?:list_projects|list_inbox|project_snapshot))`, 'i'),
      );

      // Affirmative active milestone tracking & outcome/decision delivery clauses
      expect(guidance).toMatch(
        /(?:claim(?:ing)? active tasks|claim it first)[^\n.;]*upsert_progress/i,
      );
      expect(guidance).toMatch(
        /(?:publish(?: a)?[^\n.;]*visual (?:reports?|briefs?)|visual (?:reports?|briefs?))[^\n.;]*publish_document/i,
      );
      expect(guidance).toMatch(/(?:attach|register)[^\n.;]*attach_file/i);
      expect(guidance).toMatch(
        /(?:surface|post)[^\n.;]*(?:owner choice|decision card|trade-off)[^\n.;]*ask_decision|(?:owner choice|trade-off)[^\n.;]*(?:post|via)[^\n.;]*ask_decision/i,
      );
      expect(guidance).not.toMatch(
        new RegExp(`\\b${NEGATION}\\s+(?:claim|update|publish|attach|post|surface|call)\\b[^\\n.;]*\\b(?:upsert_progress|publish_document|attach_file|ask_decision)\\b`, 'i'),
      );

      // Explicit affirmative write exemption (rejects negated forms like "Do not skip Pharos writes")
      expect(guidance).toMatch(/(?:^|[:.\n]\s*\*{0,2}\s*)skip Pharos writes for trivial one-off Q&A\b/im);
      expect(guidance).not.toMatch(new RegExp(`\\b${NEGATION}\\s+skip Pharos writes\\b`, 'i'));

      // Concise comment guidance & human-readable title policy (never raw IDs)
      expect(guidance).toMatch(/1[-–]3 sentences/);
      expect(guidance).toMatch(/human-readable/i);
      expect(guidance).toMatch(/never (?:bare )?(?:raw )?internal Pharos IDs|never raw IDs/i);
    }
  });
});
