import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Decision, WorkspaceData } from '@pharos/schema';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { CommentThread, type ThreadEntry } from './components/CommentThread';
import { answeredDecisionFor, answeredTooltip } from './lib/answeredDecision';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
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
});
