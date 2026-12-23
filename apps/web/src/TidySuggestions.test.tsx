import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { waitingCounts } from './lib/counts';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { sidebarLayer } from './state/sidebarLayer';
import { WorkspaceProvider, withoutSamples } from './state/workspace';

afterEach(() => {
  cleanup();
  sidebarLayer.reset();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function withTidy(): { data: WorkspaceData; docId: string; decId: string } {
  const data = structuredClone(INITIAL_WORKSPACE);
  const doc = data.documents.find((d) => d.projectId === 'prj_permit')!;
  const dec = data.decisions.find((d) => d.status === 'open')!;
  const base = { suggestedBy: 'claude', createdAt: '2026-12-23T10:00:00.000Z' };
  data.tidySuggestions = [
    { id: 't1', projectId: doc.projectId, kind: 'report', targetId: doc.id, targetTitle: doc.title, reason: 'Replaced by the newer page', ...base },
    { id: 't2', projectId: dec.projectId, kind: 'decision', targetId: dec.id, targetTitle: dec.title, reason: 'Already settled', ...base },
  ];
  return { data, docId: doc.id, decId: dec.id };
}

function inbox(data: WorkspaceData, server = false, entry = '/inbox') {
  return render(
    <WorkspaceProvider initialData={data} {...(server ? { initialConnectionMode: 'server' as const } : {})}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const rows = () => document.querySelectorAll('[data-tidy-row]');
const undo = () => document.querySelector<HTMLButtonElement>('[data-undo-sign] button')!;

describe('Suggested tidying in the Inbox', () => {
  it('lists every suggestion with its reason, and does not add to the waiting count', () => {
    const { data } = withTidy();
    inbox(data);
    expect(rows()).toHaveLength(2);
    expect(within(rows()[0] as HTMLElement).getByText('Replaced by the newer page')).toBeTruthy();
    expect(document.querySelector('[data-count="waiting"]')!.textContent).toBe(
      String(waitingCounts(INITIAL_WORKSPACE).total),
    );
  });

  it('is absent without suggestions, and on servers that do not send any', () => {
    inbox(structuredClone(INITIAL_WORKSPACE));
    expect(screen.queryByText('Suggested tidying')).toBeNull();
  });

  it('one click tidies all of them, and Undo brings them back', async () => {
    const { data, decId } = withTidy();
    inbox(data);
    fireEvent.click(document.querySelector('[data-tidy-all]')!);
    await waitFor(() => expect(rows()).toHaveLength(0));
    const card = () => document.querySelector(`[data-decision-row="${decId}"]`)!;
    expect(card().getAttribute('data-decision-status')).toBe('declined');
    fireEvent.click(undo());
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(card().getAttribute('data-decision-status')).toBe('open');
  });

  it('puts the list back when saving fails, even if the refresh fails too', async () => {
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    const { data, decId } = withTidy();
    inbox(data, true);
    fireEvent.click(document.querySelector('[data-tidy-all]')!);
    await waitFor(() => expect(screen.getByText('Could not save')).toBeTruthy());
    await waitFor(() => expect(rows()).toHaveLength(2));
    const card = document.querySelector(`[data-decision-row="${decId}"]`)!;
    expect(card.getAttribute('data-decision-status')).toBe('open');
    expect(undo()).toBeNull();
  });

  it('puts back only what the server skipped', async () => {
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) =>
        String(input) === '/api/tidy-suggestions'
          ? Response.json({ resolutionId: 'res1', ids: ['t1'], skippedIds: ['t2'] })
          : new Response('{}', { status: 500 }),
      ),
    );
    inbox(withTidy().data, true);
    fireEvent.click(document.querySelector('[data-tidy-all]')!);
    await waitFor(() => expect(undo()).toBeTruthy());
    expect([...rows()].map((r) => r.getAttribute('data-tidy-row'))).toEqual(['t2']);
  });

  it('offers Undo again when it fails, and shows the result even if the refresh fails', async () => {
    let undos = 0;
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        if (String(input) !== '/api/tidy-suggestions') return new Response('{}', { status: 500 });
        const { action } = JSON.parse(String(init!.body)) as { action: string };
        if (action === 'undo' && ++undos === 1) return new Response('{}', { status: 500 });
        return Response.json({ resolutionId: 'res1', ids: ['t1', 't2'], skippedIds: [] });
      }),
    );
    inbox(withTidy().data, true);
    fireEvent.click(document.querySelector('[data-tidy-all]')!);
    await waitFor(() => expect(undo()).toBeTruthy());
    fireEvent.click(undo());
    await waitFor(() => expect(screen.getByText('Could not undo')).toBeTruthy());
    expect(rows()).toHaveLength(0);
    await waitFor(() => expect(undo()).toBeTruthy());
    fireEvent.click(undo());
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it('a slow answer does not replace the Undo of a newer one', async () => {
    let finishKeep = () => {};
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        if (String(input) !== '/api/tidy-suggestions') return new Response('{}', { status: 500 });
        const { action, ids } = JSON.parse(String(init!.body)) as { action: string; ids: string[] };
        if (action === 'keep') await new Promise<void>((done) => (finishKeep = done));
        return Response.json({ resolutionId: action, ids, skippedIds: [] });
      }),
    );
    inbox(withTidy().data, true);
    fireEvent.click(document.querySelector('[data-tidy-keep]')!);
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(document.querySelector('[data-tidy-all]')!);
    await waitFor(() => expect(undo()?.title).toContain('Tidied'));
    finishKeep();
    await new Promise((done) => setTimeout(done, 50));
    expect(undo().title).toContain('Tidied');
  });

  it('stays when sample projects are hidden', () => {
    const { data } = withTidy();
    const real = data.tidySuggestions![0]!.projectId;
    for (const p of data.projects) p.isSample = p.id !== real;
    expect(withoutSamples(data).tidySuggestions!.every((s) => s.projectId === real)).toBe(true);
    expect(withoutSamples(data).tidySuggestions!.length).toBeGreaterThan(0);
  });

  it('sends one request for the whole list, one to keep, and one to undo', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        if (String(input) !== '/api/tidy-suggestions') return new Response('{}', { status: 500 });
        const body = JSON.parse(String(init!.body)) as { ids?: string[] };
        expect((init!.headers as Record<string, string>)['X-Pharos-UI']).toBe('1');
        calls.push(body);
        return Response.json({ resolutionId: 'res1', ids: body.ids ?? ['t2'], skippedIds: [] });
      }),
    );
    const { data } = withTidy();
    inbox(data, true);
    fireEvent.click(document.querySelector('[data-tidy-keep]')!);
    await waitFor(() => expect(undo()).toBeTruthy());
    fireEvent.click(document.querySelector('[data-tidy-all]')!);
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(undo().title).toContain('Tidied'));
    fireEvent.click(undo());
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls).toEqual([
      { action: 'keep', ids: ['t1'] },
      { action: 'approve', ids: ['t2'] },
      { action: 'undo', resolutionId: 'res1' },
    ]);
  });
});
