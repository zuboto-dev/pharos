import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Decision, WorkspaceData } from '@pharos/schema';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { CommentThread, type ThreadEntry } from './components/CommentThread';
import { answeredDecisionFor, answeredTooltip } from './lib/answeredDecision';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const ANSWERED_AT = '2026-12-08T20:00:00.000Z';
const base = INITIAL_WORKSPACE.decisions[0]!;
const answered: Decision = {
  ...base,
  id: 'dec_hygiene',
  title: 'Merge open-source hygiene',
  documentId: 'doc_tied',
  status: 'decided',
  chosenOptionId: base.options[0]!.id,
  updatedAt: ANSWERED_AT,
};
const stillOpen: Decision = { ...base, id: 'dec_open', title: 'Pick a courier', status: 'open' };
const data: WorkspaceData = {
  ...INITIAL_WORKSPACE,
  decisions: [...INITIAL_WORKSPACE.decisions, answered, stillOpen],
};

const note = (over: Partial<ThreadEntry>): ThreadEntry => ({
  id: 'cmt_1',
  author: 'gemini',
  to: 'owner',
  body: "Ready to merge: see Decision Card 'Merge open-source hygiene'",
  createdAt: '2026-12-08T10:00:00.000Z',
  ...over,
});

describe('A note Pharos ticked when the owner answered its decision', () => {
  it('finds the decision through its thread, its words, or the report it is tied to', () => {
    const ticked = { resolvedAt: ANSWERED_AT, resolvedBy: 'pharos' };
    const ds = data.decisions;
    expect(answeredDecisionFor({ kind: 'item', id: 'itm_x' }, note(ticked), ds)?.id).toBe(
      answered.id,
    );
    expect(
      answeredDecisionFor(
        { kind: 'item', id: 'itm_x' },
        note({ ...ticked, body: 'see dec_hygiene' }),
        ds,
      )?.id,
    ).toBe(answered.id);
    expect(
      answeredDecisionFor(
        { kind: 'document', id: 'doc_tied' },
        note({ ...ticked, body: 'Charts redone' }),
        ds,
      )?.id,
    ).toBe(answered.id);
    expect(
      answeredDecisionFor(
        { kind: 'decision', id: answered.id },
        note({ ...ticked, body: 'B?' }),
        ds,
      )?.id,
    ).toBe(answered.id);
    // Ticked by a person, or not ticked: no decision
    expect(
      answeredDecisionFor(
        { kind: 'item', id: 'itm_x' },
        note({ resolvedAt: ANSWERED_AT, resolvedBy: 'owner' }),
        ds,
      ),
    ).toBeUndefined();
    expect(answeredDecisionFor({ kind: 'item', id: 'itm_x' }, note({}), ds)).toBeUndefined();
  });

  it('shows the resolved style with the tooltip "Done when you answered \'<title>\'"', () => {
    const comments = [
      note({ id: 'cmt_auto', resolvedAt: ANSWERED_AT, resolvedBy: 'pharos' }),
      note({ id: 'cmt_hand', resolvedAt: ANSWERED_AT, resolvedBy: 'owner', body: 'Thanks' }),
      note({ id: 'cmt_open', body: 'Please add the key' }),
    ];
    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="offline">
        <CommentThread target={{ kind: 'item', id: 'itm_x' }} comments={comments} />
      </WorkspaceProvider>,
    );
    const card = (id: string) => container.querySelector<HTMLElement>(`[data-comment="${id}"]`)!;
    expect(answeredTooltip(answered)).toBe("Done when you answered 'Merge open-source hygiene'");
    expect(card('cmt_auto').getAttribute('title')).toBe(
      "Done when you answered 'Merge open-source hygiene'",
    );
    expect(card('cmt_auto').hasAttribute('data-comment-resolved')).toBe(true);
    expect(card('cmt_hand').hasAttribute('title')).toBe(false);
    expect(card('cmt_hand').hasAttribute('data-comment-resolved')).toBe(true);
    expect(card('cmt_open').hasAttribute('title')).toBe(false);
    expect(card('cmt_open').hasAttribute('data-comment-resolved')).toBe(false);
  });

  it('lets the owner edit only their own comments inline (and cancels cleanly on Escape)', async () => {
    const item = INITIAL_WORKSPACE.items[0]!;
    const comments: ThreadEntry[] = [
      {
        id: 'cmt_owner_1',
        author: 'owner',
        to: 'all',
        body: 'Original owner comment',
        createdAt: '2026-12-16T08:00:00.000Z',
      },
      {
        id: 'cmt_agent_1',
        author: 'claude',
        to: 'owner',
        body: 'Agent comment cannot be edited',
        createdAt: '2026-12-16T08:01:00.000Z',
      },
    ];
    const seededData: WorkspaceData = {
      ...data,
      items: data.items.map((i) =>
        i.id === item.id
          ? {
              ...i,
              comments: comments.map((c) => ({ ...c, itemId: item.id })),
            }
          : i,
      ),
    };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/comments/cmt_owner_1' && init?.method === 'PATCH') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              updated: {
                commentId: 'cmt_owner_1',
                targetKind: 'item',
                targetId: item.id,
                projectId: item.projectId,
                comment: {
                  id: 'cmt_owner_1',
                  itemId: item.id,
                  author: 'owner',
                  to: 'all',
                  body: 'Updated owner comment',
                  createdAt: '2026-12-16T08:00:00.000Z',
                  updatedAt: '2026-12-16T08:05:00.000Z',
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify(seededData), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container, rerender } = render(
      <WorkspaceProvider initialData={seededData} initialConnectionMode="server">
        <CommentThread target={{ kind: 'item', id: item.id }} comments={comments} />
      </WorkspaceProvider>,
    );

    // Edit button appears ONLY on owner comments, never on agent comments
    expect(container.querySelector('[data-comment-edit="cmt_owner_1"]')).toBeTruthy();
    expect(container.querySelector('[data-comment-edit="cmt_agent_1"]')).toBeNull();

    // Open editor, type draft, press Escape -> cancels without sending PATCH
    fireEvent.click(container.querySelector('[data-comment-edit="cmt_owner_1"]')!);
    const editorBox = container.querySelector<HTMLTextAreaElement>(
      '[data-comment-editor="cmt_owner_1"] textarea',
    )!;
    expect(editorBox.value).toBe('Original owner comment');
    fireEvent.change(editorBox, { target: { value: 'Discarded edit' } });
    fireEvent.keyDown(editorBox, { key: 'Escape' });
    expect(container.querySelector('[data-comment-editor="cmt_owner_1"]')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/comments/cmt_owner_1',
      expect.objectContaining({ method: 'PATCH' }),
    );

    // Reopen, edit text, click Save -> sends PATCH /api/comments/cmt_owner_1
    fireEvent.click(container.querySelector('[data-comment-edit="cmt_owner_1"]')!);
    const editorBox2 = container.querySelector<HTMLTextAreaElement>(
      '[data-comment-editor="cmt_owner_1"] textarea',
    )!;
    fireEvent.change(editorBox2, { target: { value: 'Updated owner comment' } });
    fireEvent.click(container.querySelector('[data-comment-edit-save]')!);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/comments/cmt_owner_1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ body: 'Updated owner comment', to: 'all' }),
        }),
      ),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-comment-editor="cmt_owner_1"]')).toBeNull(),
    );

    // Rerender with updatedAt displays subtle "· edited" indicator
    rerender(
      <WorkspaceProvider initialData={seededData} initialConnectionMode="server">
        <CommentThread
          target={{ kind: 'item', id: item.id }}
          comments={[
            {
              ...comments[0]!,
              body: 'Updated owner comment',
              updatedAt: '2026-12-16T08:05:00.000Z',
            },
            comments[1]!,
          ]}
        />
      </WorkspaceProvider>,
    );
    expect(container.querySelector('[data-comment="cmt_owner_1"]')!.textContent).toContain(
      '· edited',
    );
  });
});
