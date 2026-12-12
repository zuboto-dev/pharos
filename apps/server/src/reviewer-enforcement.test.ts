import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Independent agent/peer reviewer enforcement in upsert_progress', () => {
  it('requires at least one non-owner peer reviewer on new or converted action tasks and blocks clearing them', () => {
    const store = new PharosStore(makeTempDir('pharos-rev-req-'));
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_rev', name: 'Reviewer Rules', summary: 'Enforcement test' },
      });

      // Missing reviewers on new action task -> 400
      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_no_rev',
              title: 'No Reviewer Task',
              kind: 'action',
              status: 'open',
              assignee: 'Gemini',
              summary: 'Missing reviewer',
              doneWhen: 'Tests pass',
            },
          ],
        }),
      ).toThrow(/at least one independent agent\/peer reviewer/);

      // Owner-only reviewers on new action task -> 400
      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_owner_only',
              title: 'Owner Only Reviewer',
              kind: 'action',
              status: 'open',
              assignee: 'Gemini',
              reviewers: ['owner'],
              summary: 'Only owner listed',
              doneWhen: 'Tests pass',
            },
          ],
        }),
      ).toThrow(/at least one independent agent\/peer reviewer/);

      // Valid action task with peer agent + owner succeeds (even when createdBy is the reviewer)
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_valid',
            title: 'Valid Peer Reviewed Task',
            kind: 'action',
            status: 'open',
            assignee: 'Claude',
            reviewers: ['Gemini', 'owner'],
            createdBy: 'Gemini',
            summary: 'Created by Gemini for Claude, reviewed by Gemini and owner',
            doneWhen: 'UI tests pass',
          },
        ],
      });

      // Partial status update omitting reviewers keeps existing reviewers intact
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_valid',
            title: 'Valid Peer Reviewed Task',
            kind: 'action',
            status: 'in_progress',
            summary: 'Started',
          },
        ],
      });
      const updated = store.getProjectSnapshot(project.id).items.find((i) => i.id === 'itm_valid')!;
      expect(updated.reviewers).toEqual(['Gemini', 'owner']);

      // Trying to clear reviewers to [] or null or owner-only on an action task fails 400
      for (const badReviewers of [[], null, ['owner']]) {
        expect(() =>
          store.upsertProgress({
            project: { id: project.id },
            items: [
              {
                id: 'itm_valid',
                title: 'Valid Peer Reviewed Task',
                kind: 'action',
                status: 'in_progress',
                summary: 'Attempt strip',
                reviewers: badReviewers as string[] | null,
              },
            ],
          }),
        ).toThrow(/must keep at least one independent agent\/peer reviewer/);
      }
      // Single-name legacy reviewer: null is also rejected on an action task
      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_valid',
              title: 'Valid Peer Reviewed Task',
              kind: 'action',
              status: 'in_progress',
              summary: 'Attempt legacy null strip',
              reviewer: null,
            },
          ],
        }),
      ).toThrow(/must keep at least one independent agent\/peer reviewer/);

      // Non-action milestone can be created without reviewers and can clear reviewers; converting to action requires peer reviewer
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_mile',
            title: 'Beta Launch Milestone',
            kind: 'milestone',
            status: 'open',
            summary: 'Checkpoint',
            reviewers: ['Claude'],
          },
        ],
      });
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_mile',
            title: 'Beta Launch Milestone',
            kind: 'milestone',
            status: 'open',
            summary: 'Cleared on milestone',
            reviewers: [],
          },
        ],
      });
      expect(
        store.getProjectSnapshot(project.id).items.find((i) => i.id === 'itm_mile')?.reviewers,
      ).toBeUndefined();

      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_mile',
              title: 'Beta Launch Milestone',
              kind: 'action',
              status: 'open',
              summary: 'Converted to action without reviewer',
              doneWhen: 'Verified',
            },
          ],
        }),
      ).toThrow(/at least one independent agent\/peer reviewer/);
    } finally {
      store.close();
    }
  });

  it('forbids self-review via assignee or claim (case-insensitive) while allowing atomic role swaps', async () => {
    const store = new PharosStore(makeTempDir('pharos-rev-self-'));
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const { project } = store.upsertProgress({
        project: { id: 'prj_self', name: 'Self Review Block', summary: 'No self review' },
      });

      // 1. Self-review via assignee (case-insensitive) rejected over MCP
      const selfAssignRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'upsert_progress',
            arguments: {
              project: { id: project.id },
              items: [
                {
                  id: 'itm_self_1',
                  title: 'Self Reviewed Task',
                  kind: 'action',
                  status: 'open',
                  assignee: 'Gemini',
                  reviewers: ['gemini', 'Claude'],
                  summary: 'Lists itself as reviewer',
                  doneWhen: 'Done',
                },
              ],
            },
          },
        }),
      });
      expect(selfAssignRes.status).toBe(200);
      const selfAssignBody = await selfAssignRes.text();
      expect(selfAssignBody).toContain('isError');
      expect(selfAssignBody).toContain('cannot list assignee');

      // 2. Self-review via claim (even without assignee) rejected
      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_self_2',
              title: 'Self Claimed Task',
              kind: 'action',
              status: 'open',
              claim: { agent: 'Claude' },
              reviewers: ['claude', 'owner'],
              summary: 'Claimant listed as reviewer',
              doneWhen: 'Done',
            },
          ],
        }),
      ).toThrow(/cannot list active claimant "Claude" as a reviewer/);

      // 3. Create unassigned task reviewed by Gemini -> Gemini cannot claim it without changing reviewers
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_guard',
            title: 'Reviewed By Gemini',
            kind: 'action',
            status: 'open',
            assignee: 'Claude',
            reviewers: ['Gemini', 'owner'],
            summary: 'Claude builds, Gemini reviews',
            doneWhen: 'Verified',
          },
        ],
      });

      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_guard',
              title: 'Reviewed By Gemini',
              kind: 'action',
              status: 'open',
              claim: { agent: 'Gemini' },
              summary: 'Reviewer tries to claim task',
            },
          ],
        }),
      ).toThrow(/cannot list active claimant "Gemini" as a reviewer/);

      // 4. Claim conflict (409) wins over self-review (400) when another agent already holds the claim
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_guard',
            title: 'Reviewed By Gemini',
            kind: 'action',
            status: 'open',
            claim: { agent: 'Claude' },
            summary: 'Claude claims first',
          },
        ],
      });
      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_guard',
              title: 'Reviewed By Gemini',
              kind: 'action',
              status: 'open',
              claim: { agent: 'Gemini' },
              summary: 'Gemini tries to claim while Claude holds it',
            },
          ],
        }),
      ).toThrow(/already claimed by Claude/);

      // Release Claude, then atomic swap (assignee Claude -> Gemini AND reviewers Gemini -> Claude) succeeds in one call
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_guard',
            title: 'Reviewed By Gemini',
            kind: 'action',
            status: 'open',
            release: { agent: 'Claude' },
            summary: 'Claude releases before handoff',
          },
        ],
      });
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_guard',
            title: 'Reviewed By Gemini',
            kind: 'action',
            status: 'in_progress',
            assignee: 'Gemini',
            claim: { agent: 'Gemini' },
            reviewers: ['Claude', 'owner'],
            summary: 'Roles swapped atomically',
          },
        ],
      });
      const swapped = store.getProjectSnapshot(project.id).items.find((i) => i.id === 'itm_guard')!;
      expect(swapped.assignee).toBe('Gemini');
      expect(swapped.claimedBy).toBe('Gemini');
      expect(swapped.reviewers).toEqual(['Claude', 'owner']);

      // 5. Self-review is also blocked on non-action items (e.g. blocker/milestone)
      expect(() =>
        store.upsertProgress({
          project: { id: project.id },
          items: [
            {
              id: 'itm_blk_self',
              title: 'Self Reviewed Blocker',
              kind: 'blocker',
              status: 'blocked',
              assignee: 'owner',
              reviewers: ['owner'],
              summary: 'Owner cannot self-review',
            },
          ],
        }),
      ).toThrow(/cannot list assignee "owner" as a reviewer/);
    } finally {
      await handle.close();
      store.close();
    }
  });
});
