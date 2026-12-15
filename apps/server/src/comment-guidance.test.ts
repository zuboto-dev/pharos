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
    const NEGATION_RE = /\b(?:do not|don't|never|must not|should not)\b/i;
    const NEGATED_PROACTIVE_RE =
      /\b(?:do not|don't|never|must not|should not)\b[^.\n;]*\b(?:use Pharos proactively|orient)\b/i;
    const NEGATED_TOOL_RE =
      /\b(?:do not|don't|never|must not|should not)\b[^.\n;]*\b(?:list_projects|list_inbox|project_snapshot|upsert_progress|publish_document|attach_file|ask_decision)\b/i;
    const NEGATED_EXEMPTION_RE =
      /\b(?:do not|don't|never|must not|should not)\b[^.\n;]*\bskip Pharos writes\b/i;
    const DEFERRED_ORIENTATION_RE =
      /\b(?:only (?:when|if|after) (?:the )?(?:owner|user) asks|only on (?:manual )?request)\b/i;

    function findProactivePolicyViolations(text: string): string[] {
      const clauses = text
        .split(/(?:\r?\n|(?<=[.;])\s+|\s+—\s+)/)
        .map((s) => s.trim())
        .filter(Boolean);
      const affirmativeClauses = clauses.filter(
        (c) => !NEGATION_RE.test(c) && !DEFERRED_ORIENTATION_RE.test(c),
      );
      const errors: string[] = [];

      if (
        !affirmativeClauses.some((c) => /\bsubstantive multi-step work\b/i.test(c))
      ) {
        errors.push('missing affirmative substantive multi-step work trigger');
      }
      if (
        !affirmativeClauses.some((c) =>
          /(?:session start|starting substantive multi-step work)[^\n]*\bcall(?:ing)?\b[^\n]*\blist_projects\b[^\n]*\blist_inbox\b/i.test(
            c,
          ),
        )
      ) {
        errors.push(
          'missing affirmative session-start orientation clause calling list_projects and list_inbox',
        );
      }
      if (clauses.some((c) => DEFERRED_ORIENTATION_RE.test(c))) {
        errors.push('found deferred owner-request-only orientation timing');
      }
      if (
        !affirmativeClauses.some((c) =>
          /\bcall(?:ing)?\b[^\n]*\bproject_snapshot\b[^\n]*(?:stages|topics|IDs|anchored)/i.test(c),
        )
      ) {
        errors.push('missing affirmative project_snapshot orientation clause');
      }
      if (
        !affirmativeClauses.some((c) =>
          /\bclaim(?:ing)?\b[^\n]*\bupsert_progress\b/i.test(c),
        )
      ) {
        errors.push('missing affirmative task claiming/tracking clause for upsert_progress');
      }
      if (
        !affirmativeClauses.some((c) =>
          /\bpublish\b[^\n]*visual (?:reports?|briefs?)[^\n]*\bpublish_document\b/i.test(c),
        )
      ) {
        errors.push('missing affirmative visual report delivery clause for publish_document');
      }
      if (
        !affirmativeClauses.some((c) =>
          /\b(?:attach|register)\b[^\n]*\battach_file\b/i.test(c),
        )
      ) {
        errors.push('missing affirmative file attachment clause for attach_file');
      }
      if (
        !affirmativeClauses.some((c) =>
          /(?:surface|post)[^\n]*(?:owner choice|decision card|trade-off)[^\n]*\bask_decision\b|(?:owner choice|trade-off)[^\n]*(?:post|via)[^\n]*\bask_decision\b/i.test(
            c,
          ),
        )
      ) {
        errors.push('missing affirmative owner decision clause for ask_decision');
      }
      if (
        !affirmativeClauses.some((c) =>
          /\bskip Pharos writes for trivial one-off Q&A or single-line edits\b/i.test(c),
        )
      ) {
        errors.push('missing affirmative trivial one-off Q&A and single-line edits write exemption');
      }
      if (clauses.some((c) => NEGATED_PROACTIVE_RE.test(c))) {
        errors.push('found negated policy prohibiting proactive Pharos usage');
      }
      if (clauses.some((c) => NEGATED_TOOL_RE.test(c))) {
        errors.push('found negated policy prohibiting a required proactive Pharos tool');
      }
      if (clauses.some((c) => NEGATED_EXEMPTION_RE.test(c))) {
        errors.push('found negated trivial-work write exemption');
      }
      if (!/1[-–]3 sentences/.test(text)) {
        errors.push('missing concise 1-3 sentence comment guidance');
      }
      if (!/human-readable/i.test(text) || !/never (?:bare )?(?:raw )?internal Pharos IDs|never raw IDs/i.test(text)) {
        errors.push('missing human-readable titles / never raw IDs policy');
      }
      return errors;
    }

    // Strip the introductory tool-list sentence from PHAROS_AGENT_RULES so assertions verify
    // actual behavioral clauses rather than the opening tool inventory.
    const rulesBehaviorOnly = PHAROS_AGENT_RULES.slice(
      PHAROS_AGENT_RULES.indexOf('## Use Pharos Proactively'),
    );
    expect(findProactivePolicyViolations(PHAROS_MCP_INSTRUCTIONS)).toEqual([]);
    expect(findProactivePolicyViolations(rulesBehaviorOnly)).toEqual([]);

    // Negative regression fixtures: contradictory or incomplete policies MUST fail validation
    const validBaseline = [
      'When starting substantive multi-step work, call list_projects and list_inbox at session start.',
      'Call project_snapshot to reuse existing stages, topics, and IDs.',
      'Claim active tasks with upsert_progress.',
      'Publish calm visual briefs via publish_document and attach key files with attach_file.',
      'Post owner choices via ask_decision.',
      'Skip Pharos writes for trivial one-off Q&A or single-line edits.',
      'Keep comments 1-3 sentences and use human-readable titles, never raw IDs.',
    ].join('\n');
    expect(findProactivePolicyViolations(validBaseline)).toEqual([]);

    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'When starting substantive multi-step work, call list_projects and list_inbox at session start.',
          'Never use Pharos proactively for substantive multi-step work. Call list_projects and list_inbox only after the owner asks.',
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'When starting substantive multi-step work, call list_projects and list_inbox at session start.',
          'When starting substantive multi-step work, call list_projects and list_inbox only after the owner asks.',
        ),
      ).length,
    ).toBeGreaterThan(0);

    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'Claim active tasks with upsert_progress.',
          'Never keep progress live by claiming active tasks with upsert_progress.',
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'Publish calm visual briefs via publish_document and attach key files with attach_file.',
          'Publish calm visual briefs via publish_document. Do not register deliverable files via attach_file.',
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'When starting substantive multi-step work, call list_projects and list_inbox at session start.',
          'When starting substantive multi-step work, call list_projects but never use list_inbox.',
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'Skip Pharos writes for trivial one-off Q&A or single-line edits.',
          'Do not skip Pharos writes for trivial one-off Q&A or single-line edits.',
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      findProactivePolicyViolations(
        validBaseline.replace(
          'Skip Pharos writes for trivial one-off Q&A or single-line edits.',
          'Skip Pharos writes for trivial one-off Q&A.',
        ),
      ).length,
    ).toBeGreaterThan(0);
  });
});
