import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { CommentThread, type ThreadEntry } from './components/CommentThread';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const doc = INITIAL_WORKSPACE.documents[0]!;
const file = INITIAL_WORKSPACE.files[0]!;
const item = INITIAL_WORKSPACE.items[0]!;
const decision = INITIAL_WORKSPACE.decisions[0]!;

function renderThread(comments: readonly ThreadEntry[]) {
  return render(
    <MemoryRouter>
      <WorkspaceProvider initialData={INITIAL_WORKSPACE} initialConnectionMode="offline">
        <CommentThread target={{ kind: 'item', id: item.id }} comments={comments} />
      </WorkspaceProvider>
    </MemoryRouter>,
  );
}

describe('Comment auto-links, hyperlinks, collapse, and inline resolve', () => {
  it('auto-links Pharos report, file, task, and decision IDs to readable titles and opens files', () => {
    const { container } = renderThread([
      {
        id: 'cmt_refs',
        author: 'gemini',
        to: 'codex',
        body: `Audit in ${doc.id} (${file.id}), blocks ${item.id}, see ${decision.id}.`,
        createdAt: '2026-12-11T10:00:00.000Z',
      },
    ]);

    const docLink = container.querySelector<HTMLAnchorElement>(`[data-comment-link="document:${doc.id}"]`);
    expect(docLink).toBeTruthy();
    expect(docLink!.textContent).toContain(doc.title);
    expect(docLink!.getAttribute('href')).toBe(`/projects/${doc.projectId}/docs/${doc.id}`);

    const fileBtn = container.querySelector<HTMLButtonElement>(`[data-comment-link="file:${file.id}"]`);
    expect(fileBtn).toBeTruthy();
    expect(fileBtn!.textContent).toContain(file.name);

    const itemLink = container.querySelector<HTMLAnchorElement>(`[data-comment-link="item:${item.id}"]`);
    expect(itemLink).toBeTruthy();
    expect(itemLink!.textContent).toContain(item.title);

    const decLink = container.querySelector<HTMLAnchorElement>(`[data-comment-link="decision:${decision.id}"]`);
    expect(decLink).toBeTruthy();
    expect(decLink!.textContent).toContain(decision.title);
  });

  it('auto-links exact report titles, Markdown links, and safe URLs while ignoring javascript: URLs', () => {
    const { container } = renderThread([
      {
        id: 'cmt_links',
        author: 'claude',
        to: 'codex',
        body: `See "${doc.title}", [Spec](https://example.com/spec), bare (https://example.org/docs/guide.), and [Bad](javascript:alert(1)).`,
        createdAt: '2026-12-11T10:05:00.000Z',
      },
    ]);

    const titleLink = container.querySelector<HTMLAnchorElement>(`[data-comment-link="document:${doc.id}"]`);
    expect(titleLink).toBeTruthy();
    expect(titleLink!.textContent).toContain(doc.title);

    const extLinks = [...container.querySelectorAll<HTMLAnchorElement>('[data-comment-link="external"]')];
    expect(extLinks.map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com/spec',
      'https://example.org/docs/guide',
    ]);
    expect(extLinks.every((a) => a.getAttribute('rel') === 'noopener noreferrer')).toBe(true);
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it('auto-links human-readable Markdown [Title](id) and quoted file/task titles without showing raw IDs', () => {
    const { container } = renderThread([
      {
        id: 'cmt_human',
        author: 'gemini',
        to: 'owner',
        body: `Uploaded [${file.name}](${file.id}) and reviewed "${item.title}".`,
        createdAt: '2026-12-11T10:10:00.000Z',
      },
    ]);

    const fileBtn = container.querySelector<HTMLButtonElement>(`[data-comment-link="file:${file.id}"]`);
    expect(fileBtn).toBeTruthy();
    expect(fileBtn!.textContent).toContain(file.name);
    expect(fileBtn!.getAttribute('title')).toBe(`Preview file: ${file.name}`);

    const taskLink = container.querySelector<HTMLAnchorElement>(`[data-comment-link="item:${item.id}"]`);
    expect(taskLink).toBeTruthy();
    expect(taskLink!.textContent).toContain(item.title);
    expect(container.textContent).not.toContain(file.id);
    expect(container.textContent).not.toContain(item.id);
  });

  it('clamps long comments behind Show more / Show less while keeping short comments unclamped', () => {
    const longBody = 'A'.repeat(360);
    const { container } = renderThread([
      {
        id: 'cmt_short',
        author: 'gemini',
        to: 'codex',
        body: 'Short handoff.',
        createdAt: '2026-12-11T10:00:00.000Z',
      },
      {
        id: 'cmt_long',
        author: 'gemini',
        to: 'codex',
        body: longBody,
        createdAt: '2026-12-11T10:01:00.000Z',
      },
    ]);

    const shortEl = container.querySelector('[data-comment="cmt_short"]')!;
    expect(shortEl.querySelector('[data-comment-toggle]')).toBeNull();

    const longEl = container.querySelector('[data-comment="cmt_long"]')!;
    const toggle = longEl.querySelector<HTMLButtonElement>('[data-comment-toggle]')!;
    expect(toggle.textContent).toBe('Show more');
    expect(longEl.querySelector('p')!.className).toContain('line-clamp-4');

    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Show less');
    expect(longEl.querySelector('p')!.className).not.toContain('line-clamp-4');
  });

  it('clears passive owner comments like blue dots on open and only shows Confirm read when requiresAck is true', () => {
    const { container } = renderThread([
      {
        id: 'cmt_agent_all',
        author: 'gemini',
        to: 'all',
        body: 'Heads-up note for everyone.',
        createdAt: '2026-12-11T10:00:00.000Z',
      },
      {
        id: 'cmt_ack_required',
        author: 'claude',
        to: 'owner',
        body: 'Please confirm you reviewed the updated cutoff date.',
        requiresAck: true,
        createdAt: '2026-12-11T10:00:30.000Z',
      },
      {
        id: 'cmt_agent_peer',
        author: 'gemini',
        to: 'codex',
        body: 'Peer-only handoff.',
        createdAt: '2026-12-11T10:01:00.000Z',
      },
      {
        id: 'cmt_owner_all',
        author: 'owner',
        to: 'all',
        body: 'Owner note to all agents.',
        createdAt: '2026-12-11T10:02:00.000Z',
      },
    ]);

    // Passive comment: shows blue unread dot during this visit and NO redundant checkout button
    const agentAll = container.querySelector('[data-comment="cmt_agent_all"]')!;
    expect(agentAll.textContent).toContain('Everyone');
    expect(agentAll.querySelector('[data-unread-mark]')).toBeTruthy();
    expect(agentAll.querySelector('[data-comment-resolve]')).toBeNull();

    // Agent-flagged check-read comment: stays waiting and renders explicit Confirm read button
    const ackNote = container.querySelector('[data-comment="cmt_ack_required"]')!;
    expect(ackNote.getAttribute('data-comment-waiting')).toBe('true');
    const confirmBtn = ackNote.querySelector<HTMLButtonElement>('[data-comment-resolve="cmt_ack_required"]');
    expect(confirmBtn).toBeTruthy();
    expect(confirmBtn!.textContent).toContain('Confirm read');

    const peerOnly = container.querySelector('[data-comment="cmt_agent_peer"]')!;
    expect(peerOnly.querySelector('[data-comment-resolve]')).toBeNull();
    expect(peerOnly.querySelector('[data-unread-mark]')).toBeNull();

    const ownerAll = container.querySelector('[data-comment="cmt_owner_all"]')!;
    expect(ownerAll.textContent).toContain('All agents');
    expect(ownerAll.querySelector('[data-comment-resolve]')).toBeNull();

    // Clicking Confirm read triggers resolveComment without throwing
    fireEvent.click(screen.getByRole('button', { name: 'Mark resolved' }));
  });
});
