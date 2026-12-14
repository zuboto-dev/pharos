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

  it('documents the proactive session rhythm, concise-comment, and human-readable-title rules in MCP instructions and setup rules', () => {
    expect(PHAROS_MCP_INSTRUCTIONS).toMatch(/use Pharos proactively/i);
    expect(PHAROS_MCP_INSTRUCTIONS).toMatch(/list_projects and list_inbox/);
    expect(PHAROS_MCP_INSTRUCTIONS).toMatch(/1-3 sentences/);
    expect(PHAROS_MCP_INSTRUCTIONS).toMatch(/publish_document/);
    expect(PHAROS_MCP_INSTRUCTIONS).toMatch(/human-readable/i);
    expect(PHAROS_AGENT_RULES).toMatch(/Use Pharos Proactively/i);
    expect(PHAROS_AGENT_RULES).toMatch(/Orient automatically at session start/i);
    expect(PHAROS_AGENT_RULES).toMatch(/Speak in human-readable titles, never raw IDs/);
    expect(PHAROS_AGENT_RULES).toMatch(/Keep comments short and link reports/);
    expect(PHAROS_AGENT_RULES).toMatch(/1–3 sentences/);
  });
});
