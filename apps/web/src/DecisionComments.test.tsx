import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { Decision, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { answeredDecisionFor, answeredTooltip } from './lib/answeredDecision';
import { waitingCounts } from './lib/counts';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function linkedDecisionData(): {
  data: WorkspaceData;
  docId: string;
  decA: Decision;
  decB: Decision;
} {
  const data = structuredClone(INITIAL_WORKSPACE);
  const projectId = 'prj_permit';
  // Clear unrelated open decisions / comments in prj_permit so waiting counts reflect only the test cases
  for (const d of data.decisions) {
    if (d.projectId === projectId) {
      d.status = 'decided';
      d.chosenOptionId = d.options[0]?.id;
      d.decidedBy = 'owner';
      d.comments = [];
    }
  }
  for (const i of data.items) {
    if (i.projectId === projectId) i.comments = [];
  }
  for (const doc of data.documents) {
    if (doc.projectId === projectId) doc.comments = [];
  }

  const decA = data.decisions.find((d) => d.projectId === projectId && d.documentId)!;
  const docId = decA.documentId!;
  const decB: Decision = {
    ...structuredClone(decA),
    id: 'dec_prm_sibling',
    title: 'Confirm secondary escrow clause',
    updatedAt: '2026-12-17T11:05:31.834Z',
    comments: [],
  };
  data.decisions.push(decB);
  return { data, docId, decA, decB };
}

function renderAt(entry: string, data: WorkspaceData, mode: 'offline' | 'server' = 'offline') {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('Comments stored on report-linked decisions stay visible and clearable', () => {
  it('renders a passive owner comment on a report-linked decision and auto-clears the waiting badge on open', async () => {
    const { data, decA } = linkedDecisionData();
    decA.comments = [
      {
        id: 'cmt_dec_passive',
        decisionId: decA.id,
        author: 'claude',
        to: 'owner',
        body: 'You answered this in chat; one click closes the card.',
        createdAt: '2026-12-17T11:10:03.530Z',
      },
    ];
    expect(waitingCounts(data, decA.projectId)).toEqual({ decisions: 0, comments: 1, total: 1 });

    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', undefined);

    const { container } = renderAt(`/inbox?decision=${decA.id}`, data, 'server');
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${decA.id}"]`)!;
    const card = panel.querySelector<HTMLElement>('[data-comment="cmt_dec_passive"]')!;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('You answered this in chat; one click closes the card.');
    // Stays full contrast with a blue unread dot during the first visit while resolving
    expect(card.querySelector('[data-unread-mark]')).toBeTruthy();
    expect(card.hasAttribute('data-comment-resolved')).toBe(false);
    // Sidebar badge for prj_permit cleared from 1 to 0
    expect(
      container.querySelector(`[data-sidebar-project="${decA.projectId}"] [data-waiting-count]`),
    ).toBeNull();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (call) =>
            String((call as unknown[])[0]) === '/api/comments/cmt_dec_passive/resolve' &&
            ((call as unknown[])[1] as RequestInit | undefined)?.method === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('shows Confirm read for a requiresAck decision comment on a report-linked decision and clears it on click', () => {
    const { data, decA } = linkedDecisionData();
    decA.comments = [
      {
        id: 'cmt_dec_ack',
        decisionId: decA.id,
        author: 'claude',
        to: 'owner',
        body: 'Please confirm you reviewed the updated numbers.',
        requiresAck: true,
        createdAt: '2026-12-17T11:10:03.530Z',
      },
    ];

    const { container } = renderAt(`/inbox?decision=${decA.id}`, data);
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${decA.id}"]`)!;
    const card = panel.querySelector<HTMLElement>('[data-comment="cmt_dec_ack"]')!;
    expect(card).toBeTruthy();
    expect(card.getAttribute('data-comment-waiting')).toBe('true');
    expect(
      container.querySelector(`[data-sidebar-project="${decA.projectId}"] [data-waiting-count]`)
        ?.textContent,
    ).toBe('1');

    fireEvent.click(within(card).getByRole('button', { name: 'Mark resolved' }));
    expect(
      container.querySelector(`[data-sidebar-project="${decA.projectId}"] [data-waiting-count]`),
    ).toBeNull();
    expect(card.hasAttribute('data-comment-resolved')).toBe(true);
  });

  it('merges report and decision comments chronologically in the decision panel without leaking sibling decision comments', () => {
    const { data, docId, decA, decB } = linkedDecisionData();
    const doc = data.documents.find((d) => d.id === docId)!;
    doc.comments = [
      {
        id: 'cmt_doc_1',
        documentId: docId,
        author: 'gemini',
        body: 'First report note',
        createdAt: '2026-12-17T10:00:00.000Z',
      },
      {
        id: 'cmt_doc_3',
        documentId: docId,
        author: 'owner',
        body: 'Third report note',
        createdAt: '2026-12-17T12:00:00.000Z',
      },
    ];
    decA.comments = [
      {
        id: 'cmt_deca_2',
        decisionId: decA.id,
        author: 'claude',
        to: 'owner',
        body: 'Second note on decision A',
        createdAt: '2026-12-17T11:00:00.000Z',
      },
    ];
    decB.comments = [
      {
        id: 'cmt_decb_4',
        decisionId: decB.id,
        author: 'codex',
        to: 'owner',
        body: 'Sibling note on decision B',
        createdAt: '2026-12-17T13:00:00.000Z',
      },
    ];

    const { container } = renderAt(`/inbox?decision=${decA.id}`, data);
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${decA.id}"]`)!;
    const ids = [...panel.querySelectorAll<HTMLElement>('[data-comment]')].map((el) =>
      el.getAttribute('data-comment'),
    );
    expect(ids).toEqual(['cmt_doc_1', 'cmt_deca_2', 'cmt_doc_3']);
    // Decision A's panel keeps its own comment free of redundant context tags and never touches decision B's unread note
    expect(panel.querySelector('[data-comment-context]')).toBeNull();
    expect(
      container.querySelector(`[data-sidebar-project="${decA.projectId}"] [data-waiting-count]`)
        ?.textContent,
    ).toBe('1');
  });

  it('shows linked decision comments on ReportReaderPage with decision context labels and clears passive ones on open', () => {
    const { data, docId, decA, decB } = linkedDecisionData();
    const doc = data.documents.find((d) => d.id === docId)!;
    doc.comments = [
      {
        id: 'cmt_doc_early',
        documentId: docId,
        author: 'gemini',
        body: 'Report baseline note',
        createdAt: '2026-12-17T10:00:00.000Z',
      },
    ];
    decA.comments = [
      {
        id: 'cmt_deca_report',
        decisionId: decA.id,
        author: 'claude',
        to: 'owner',
        body: 'Follow-up on decision A',
        createdAt: '2026-12-17T11:00:00.000Z',
      },
    ];
    decB.comments = [
      {
        id: 'cmt_decb_report',
        decisionId: decB.id,
        author: 'codex',
        body: 'Follow-up on decision B',
        createdAt: '2026-12-17T12:00:00.000Z',
      },
    ];

    const { container } = renderAt(`/projects/${decA.projectId}/docs/${docId}`, data);
    const thread = container.querySelector<HTMLElement>(
      '#comments [data-comment-thread="document"]',
    )!;
    const ids = [...thread.querySelectorAll<HTMLElement>('[data-comment]')].map((el) =>
      el.getAttribute('data-comment'),
    );
    expect(ids).toEqual(['cmt_doc_early', 'cmt_deca_report', 'cmt_decb_report']);
    expect(
      thread.querySelector('[data-comment="cmt_doc_early"] [data-comment-context]'),
    ).toBeNull();
    expect(
      thread.querySelector('[data-comment="cmt_deca_report"] [data-comment-context]')?.textContent,
    ).toContain(decA.title);
    expect(
      thread.querySelector('[data-comment="cmt_decb_report"] [data-comment-context]')?.textContent,
    ).toContain(decB.title);
    // Passive owner comment on decision A was auto-cleared when the report opened
    expect(
      container.querySelector(`[data-sidebar-project="${decA.projectId}"] [data-waiting-count]`),
    ).toBeNull();
  });

  it('attributes auto-resolved decision comments to their exact decision even inside a shared report thread', () => {
    const { data, docId, decA, decB } = linkedDecisionData();
    const resolvedAt = '2026-12-17T11:05:45.000Z';
    decA.updatedAt = resolvedAt;
    decB.updatedAt = resolvedAt;
    const match = answeredDecisionFor(
      { kind: 'document', id: docId },
      {
        decisionId: decB.id,
        body: 'Generic reminder without title',
        resolvedAt,
        resolvedBy: 'pharos',
      },
      data.decisions,
    );
    expect(match?.id).toBe(decB.id);
    expect(answeredTooltip(match!)).toBe(`Done when you answered '${decB.title}'`);
  });

  it('lets the owner edit an owner-authored comment stored directly on a report-linked decision', async () => {
    const { data, decA } = linkedDecisionData();
    decA.comments = [
      {
        id: 'cmt_dec_owner_edit',
        decisionId: decA.id,
        author: 'owner',
        body: 'Original decision note',
        createdAt: '2026-12-17T11:00:00.000Z',
      },
    ];

    const { container } = renderAt(`/inbox?decision=${decA.id}`, data);
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${decA.id}"]`)!;
    const card = panel.querySelector<HTMLElement>('[data-comment="cmt_dec_owner_edit"]')!;
    fireEvent.click(card.querySelector('[data-comment-edit="cmt_dec_owner_edit"]')!);
    const box = within(card).getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(box, { target: { value: 'Edited decision note' } });
    await act(async () => {
      fireEvent.click(card.querySelector('[data-comment-edit-save]')!);
    });
    expect(card.textContent).toContain('Edited decision note');
  });
});
