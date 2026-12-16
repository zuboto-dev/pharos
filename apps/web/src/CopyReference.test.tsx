import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { fileParent } from './lib/askTargets';
import { MAP_LIST_KEY } from './components/SensecapeRoadmap';
import { buildFinderIndex, parseReportPick, referenceText, reportPickText, screenGroupText } from './lib/finder';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

const ORIGIN = window.location.origin;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/** The last text put on the clipboard. */
function clipboard(): string {
  return String(writeText.mock.calls.at(-1)?.[0] ?? '');
}

/** The sample data plus a file only a task lists, and a file nothing lists. */
function sampleData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const base = data.files.find((f) => f.id === 'file_prm_escrow')!;
  data.files.push(
    { ...base, id: 'file_prm_photo', name: 'Site-Photo.jpg', fileType: 'image' },
    { ...base, id: 'file_prm_loose', name: 'Loose-Note.txt', fileType: 'note' },
  );
  data.items.find((i) => i.id === 'itm_prm_2')!.evidenceFileIds.push('file_prm_photo');
  return data;
}

let latest: WorkspaceData | null = null;
function DataProbe() {
  latest = useWorkspace().data;
  return null;
}
let where = '';
function LocationProbe() {
  const loc = useLocation();
  where = `${loc.pathname}${loc.search}`;
  return null;
}

function renderAt(entry: string, data: WorkspaceData = sampleData()) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <DataProbe />
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function pickButton() {
  const sidebar = document.querySelector('aside')!;
  return within(sidebar).getByRole('button', { name: 'Copy reference' });
}

const picking = () => document.documentElement.hasAttribute('data-picking');

/** Clicks a thing while picking; the copy is awaited. */
async function pickClick(el: Element) {
  await act(async () => {
    fireEvent.click(el);
  });
}

const ref = (kind: 'task' | 'decision' | 'report' | 'file', id: string, projectId = 'prj_permit') =>
  referenceText(latest!, { kind, id, projectId }, ORIGIN);

describe('Copy reference: the sidebar button points and copies, nothing to fill in', () => {
  it('one quiet button with a crosshair and the words, at the size of the other primary actions', () => {
    renderAt('/inbox');
    const btn = pickButton();
    expect(btn.textContent).toBe('Copy reference');
    expect(btn.querySelector('svg')).toBeTruthy();
    expect(btn.className).toContain('h-ctl');
    expect(btn.className).toContain('rounded-ctl');
    expect(btn.getAttribute('title')).toMatch(/⌘ ⇧ X/);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('goes straight into pick mode with no dialog: crosshair, outline and a path label on the thing under the pointer', () => {
    renderAt('/projects/prj_permit');
    fireEvent.click(pickButton());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(picking()).toBe(true);
    expect(pickButton().getAttribute('aria-pressed')).toBe('true');
    const styles = [...document.querySelectorAll('style')].map((st) => st.textContent).join('\n');
    expect(styles).toContain('html[data-picking] *{cursor:crosshair!important}');
    // Nothing under the pointer: no outline
    expect(document.querySelector('[data-pick-outline]')).toBeNull();
  });

  it('a click on a map card copies its exact reference, does not open it, and ends pick mode', async () => {
    renderAt('/projects/prj_permit?task=itm_prm_2');
    fireEvent.click(pickButton());
    const card = document.querySelector<HTMLElement>('[data-map-task]:not([data-map-task="itm_prm_2"])')!;
    expect(card).toBeTruthy();
    const id = card.getAttribute('data-map-task')!;
    // Hovering shows the outline and the path label
    fireEvent.pointerMove(card);
    expect(document.querySelector('[data-pick-outline]')).toBeTruthy();
    const title = latest!.items.find((i) => i.id === id)!.title;
    expect(document.querySelector('[data-pick-label]')!.textContent!.endsWith(`› ${title}`)).toBe(true);
    const before = where;
    await pickClick(card);
    expect(where).toBe(before);
    expect(clipboard()).toBe(ref('task', id));
    expect(picking()).toBe(false);
    expect(document.querySelector('[data-pick-outline]')).toBeNull();
    // The wordless tick on the button
    expect(pickButton().hasAttribute('data-copied')).toBe(true);
  });

  it('a click on a Library row copies the report reference and does not open it', async () => {
    renderAt('/projects/prj_permit/docs');
    fireEvent.click(pickButton());
    const row = document.querySelector<HTMLElement>('[data-library-item]')!;
    const id = row.getAttribute('data-library-item')!;
    await pickClick(row.querySelector('a') ?? row);
    expect(where).toBe('/projects/prj_permit/docs');
    expect(clipboard()).toBe(ref('report', id));
  });

  it('a click on a decision row in the Inbox copies the decision reference', async () => {
    renderAt('/inbox');
    fireEvent.click(pickButton());
    const row = document.querySelector<HTMLElement>('[data-decision-row]')!;
    expect(row).toBeTruthy();
    const id = row.getAttribute('data-decision-row')!;
    const projectId = latest!.decisions.find((d) => d.id === id)!.projectId;
    await pickClick(row);
    expect(where).toBe('/inbox');
    expect(clipboard()).toBe(ref('decision', id, projectId));
    expect(clipboard()).toContain(`Pharos id: ${id}`);
  });

  it('Escape cancels: nothing copied, the open panel stays open; a second click on the button also stops', async () => {
    renderAt('/projects/prj_permit?task=itm_prm_2');
    fireEvent.click(pickButton());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(picking()).toBe(false);
    expect(where).toBe('/projects/prj_permit?task=itm_prm_2');
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(pickButton());
    expect(picking()).toBe(true);
    fireEvent.click(pickButton());
    expect(picking()).toBe(false);
    // Clicks work as before once it has stopped
    const card = document.querySelector<HTMLElement>('[data-map-task]:not([data-map-task="itm_prm_2"])')!;
    fireEvent.click(card);
    expect(where).not.toBe('/projects/prj_permit?task=itm_prm_2');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('⌘⇧X starts and stops pick mode (⌘⇧C belongs to the browser inspector)', () => {
    renderAt('/inbox');
    fireEvent.keyDown(window, { key: 'X', code: 'KeyX', metaKey: true, shiftKey: true });
    expect(picking()).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(window, { key: 'X', code: 'KeyX', metaKey: true, shiftKey: true });
    expect(picking()).toBe(false);
  });
});

describe('Picking inside a report', () => {
  it('tells the report frame to start and stop, and turns its pharos:picked message into the reference', async () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow');
    const frame = document.querySelector<HTMLIFrameElement>('main iframe[sandbox]')!;
    expect(frame).toBeTruthy();
    const frameWin = frame.contentWindow!;
    expect(frameWin).toBeTruthy();
    const sent: unknown[] = [];
    vi.spyOn(frameWin, 'postMessage').mockImplementation(((msg: unknown) => {
      sent.push(msg);
    }) as typeof frameWin.postMessage);

    fireEvent.click(pickButton());
    expect(sent).toContainEqual({ type: 'pharos:pick-start' });

    const picked = {
      type: 'pharos:picked',
      headings: ['Escrow & Permit Readiness', 'Deposit timing', 'Filing'],
      kind: 'paragraph',
      text: '  Deposit #3 is filed   after the permit clears.  ',
      anchor: 'filing',
      section: 'Deposit timing',
    };
    // A message from anywhere but the report frame is ignored
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: picked, source: window }));
    });
    expect(writeText).not.toHaveBeenCalled();
    expect(picking()).toBe(true);

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: picked, source: frameWin as unknown as Window }));
    });
    const doc = latest!.documents.find((d) => d.id === 'doc_prm_escrow')!;
    const project = latest!.projects.find((p) => p.id === doc.projectId)!;
    expect(clipboard()).toBe(
      [
        `Pharos · ${project.name} › Library › ${doc.topic ?? doc.folder} › Report "${doc.title}" › Section "Deposit timing" › Section "Filing" › paragraph`,
        'Excerpt: Deposit #3 is filed after the permit clears.',
        `Pharos id: doc_prm_escrow · Link: ${ORIGIN}/projects/prj_permit/docs/doc_prm_escrow?section=Deposit%20timing#filing`,
      ].join('\n'),
    );
    expect(picking()).toBe(false);
    expect(sent.at(-1)).toEqual({ type: 'pharos:pick-end' });
    expect(pickButton().hasAttribute('data-copied')).toBe(true);
  });

  it('Escape inside the frame (pharos:pick-cancel) stops pick mode and ends it in every frame', () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow');
    const frameWin = document.querySelector<HTMLIFrameElement>('main iframe[sandbox]')!.contentWindow!;
    const sent: unknown[] = [];
    vi.spyOn(frameWin, 'postMessage').mockImplementation(((msg: unknown) => {
      sent.push(msg);
    }) as typeof frameWin.postMessage);
    fireEvent.click(pickButton());
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'pharos:pick-cancel' }, source: frameWin as unknown as Window }),
      );
    });
    expect(picking()).toBe(false);
    expect(sent.at(-1)).toEqual({ type: 'pharos:pick-end' });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('a picked message is ignored when pick mode is off', async () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow');
    const frameWin = document.querySelector<HTMLIFrameElement>('main iframe[sandbox]')!.contentWindow!;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'pharos:picked', headings: [], kind: 'paragraph', text: 'x' },
          source: frameWin as unknown as Window,
        }),
      );
    });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('reads the message strictly: unknown kinds refused, text cut near 600 characters at a line end, bad anchors dropped', () => {
    expect(parseReportPick({ type: 'pharos:picked', kind: 'script', headings: [], text: 'x' })).toBeNull();
    expect(parseReportPick({ type: 'pharos:other', kind: 'paragraph' })).toBeNull();
    const long = parseReportPick({
      type: 'pharos:picked',
      kind: 'table',
      headings: ['A', 42, ' B  '],
      text: 'word '.repeat(300),
      anchor: '"><img src=x>',
    })!;
    expect(long.headings).toEqual(['A', 'B']);
    expect(long.text.length).toBeLessThanOrEqual(601);
    expect(long.text.endsWith('…')).toBe(true);
    expect(long.anchor).toBeUndefined();
    // The report's title as its first heading is named once
    const data = sampleData();
    const doc = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
    const text = reportPickText(data, doc.id, { headings: [doc.title], kind: 'chart', text: '' }, ORIGIN);
    expect(text.split('\n')[0]!.endsWith(`Report "${doc.title}" › chart`)).toBe(true);
    expect(text.split('\n')).toHaveLength(2);
    // Section headings in the path are cut to about 60 characters; the excerpt keeps its words
    const longHeading = 'How teams prevent AI slop: deterministic checks and locked layouts carry the highest return';
    const cut = reportPickText(data, doc.id, { headings: [longHeading], kind: 'paragraph', text: 'Full words stay.' }, ORIGIN);
    expect(cut.split('\n')[0]!.endsWith('› Section "How teams prevent AI slop: deterministic checks and locked…" › paragraph')).toBe(true);
    expect(cut.split('\n')[1]).toBe('Excerpt: Full words stay.');
  });

  it('takes every kind the report can name, with its one detail line: the point, the cell, the meaning, the file id', () => {
    const data = sampleData();
    const doc = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
    for (const kind of ['table row', 'table cell', 'table column', 'stat', 'button', 'callout', 'term', 'file', 'caption', 'link', 'text', 'card', 'block']) {
      expect(parseReportPick({ type: 'pharos:picked', kind, headings: [], text: 'x' })?.kind).toBe(kind);
    }
    const ref = (msg: Record<string, unknown>) =>
      reportPickText(data, doc.id, parseReportPick({ type: 'pharos:picked', headings: ['Money'], ...msg })!, ORIGIN).split('\n');
    expect(ref({ kind: 'chart', text: 'Balance by month', detail: 'Nov: 14' }).slice(1, 3)).toEqual(['Excerpt: Balance by month', 'Point: Nov: 14']);
    expect(ref({ kind: 'table cell', text: 'Item: Deposit · Amount: $4,000', detail: 'Amount: $4,000' })[2]).toBe('Cell: Amount: $4,000');
    expect(ref({ kind: 'term', text: 'NAICS', detail: 'Industry code' })[2]).toBe('Meaning: Industry code');
    expect(ref({ kind: 'file', text: 'Resume v6.0', detail: 'fil_resume' })[2]).toBe('File id: fil_resume');
    const stat = ref({ kind: 'stat', text: '14 left · Open items' });
    expect(stat[0]!.endsWith('› Section "Money" › stat')).toBe(true);
    expect(stat).toHaveLength(3);
  });
});

describe('Resolved comments keep their contrast', () => {
  it('shows a resolved comment in the muted text colour, never by fading the whole card', () => {
    const data = sampleData();
    const doc = data.documents.find((d) => d.id === 'doc_prm_capital')!;
    doc.comments = [
      { id: 'cmt_old', documentId: doc.id, author: 'claude', to: 'owner', body: 'Done.', createdAt: '2026-12-01T10:00:00.000Z', resolvedAt: '2026-12-02T10:00:00.000Z' },
      { id: 'cmt_new', documentId: doc.id, author: 'claude', to: 'owner', body: 'Open.', createdAt: '2026-12-03T10:00:00.000Z' },
    ];
    renderAt('/projects/prj_permit/docs/doc_prm_capital', data);
    const old = document.querySelector<HTMLElement>('[data-comment="cmt_old"]')!;
    const open = document.querySelector<HTMLElement>('[data-comment="cmt_new"]')!;
    expect(old.style.opacity).toBe('');
    expect(old.style.color).toBe('var(--mute)');
    expect(old.querySelector('p')!.style.color).toBe('var(--mute)');
    expect(old.hasAttribute('data-comment-resolved')).toBe(true);
    expect(open.style.color).toBe('var(--ink)');
    expect(open.hasAttribute('data-comment-resolved')).toBe(false);
  });
});

describe('A file’s place in its reference', () => {
  it('finds a file’s report first, else its task, else none', () => {
    const data = sampleData();
    expect(fileParent(data, data.files.find((f) => f.id === 'file_prm_escrow')!)).toMatchObject({
      kind: 'document',
      id: 'doc_prm_escrow',
    });
    expect(fileParent(data, data.files.find((f) => f.id === 'file_prm_photo')!)).toMatchObject({
      kind: 'item',
      id: 'itm_prm_2',
    });
    expect(fileParent(data, data.files.find((f) => f.id === 'file_prm_loose')!)).toBeNull();
  });
});

describe('A picked block reads as lines, and the pick widens and narrows', () => {
  it('a block of several lines pastes as "Excerpt:" with each line indented under it', () => {
    const data = sampleData();
    const doc = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
    const pick = parseReportPick({
      type: 'pharos:picked',
      kind: 'filter bar',
      headings: [],
      text: 'View:  All · Unchecked\n\n\u0007Who: Everyone · Forms',
      detail: 'Papers to gather',
    })!;
    expect(pick.text).toBe('View: All · Unchecked\nWho: Everyone · Forms');
    const lines = reportPickText(data, doc.id, pick, ORIGIN).split('\n');
    expect(lines[0]!.endsWith('› filter bar')).toBe(true);
    expect(lines.slice(1, 5)).toEqual(['Excerpt:', '  View: All · Unchecked', '  Who: Everyone · Forms', 'Controls: Papers to gather']);
    // Nested list items keep their indent; a long block is cut where a line ends
    const list = parseReportPick({ type: 'pharos:picked', kind: 'list', headings: [], text: '- One\n  - Inner\n' + 'x'.repeat(590) })!;
    expect(list.text).toBe('- One\n  - Inner\n…');
    for (const kind of ['filter bar', 'checklist', 'checklist item', 'file list', 'list']) {
      expect(parseReportPick({ type: 'pharos:picked', kind, headings: [], text: 'x' })?.kind).toBe(kind);
    }
  });

  it('while picking, ↑ / ↓ go to the report under the pointer; outside pick mode they are left alone', () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow');
    const frameWin = document.querySelector<HTMLIFrameElement>('main iframe[sandbox]')!.contentWindow!;
    const sent: unknown[] = [];
    vi.spyOn(frameWin, 'postMessage').mockImplementation(((msg: unknown) => {
      sent.push(msg);
    }) as typeof frameWin.postMessage);
    const arrow = (key: string) => {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(arrow('ArrowUp')).toBe(false);
    fireEvent.click(pickButton());
    expect(arrow('ArrowUp')).toBe(true);
    expect(arrow('ArrowDown')).toBe(true);
    expect(sent).toEqual([{ type: 'pharos:pick-start' }, { type: 'pharos:pick-wider' }, { type: 'pharos:pick-narrower' }]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(picking()).toBe(false);
    expect(arrow('ArrowUp')).toBe(false);
    expect(sent.filter((m) => (m as { type: string }).type === 'pharos:pick-wider')).toHaveLength(1);
  });

  it('on the map, ↑ widens a task card to its phase, from the task’s data, and copies the phase’s tasks', async () => {
    renderAt('/projects/prj_permit?task=itm_prm_2');
    fireEvent.click(pickButton());
    const card = document.querySelector<HTMLElement>('[data-map-task]:not([data-map-task="itm_prm_2"])')!;
    const item = latest!.items.find((i) => i.id === card.getAttribute('data-map-task'))!;
    const phases = latest!.stages.filter((s) => s.projectId === 'prj_permit').sort((a, b) => a.order - b.order);
    const stage = phases.find((s) => s.id === item.stageId)!;
    const name = `Phase ${phases.indexOf(stage) + 1}: ${stage.title}`;
    fireEvent.pointerMove(card);
    const label = () => document.querySelector('[data-pick-label]')!.textContent;
    for (let i = 0; i < 4 && label() !== name; i++) fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(label()).toBe(name);
    // At the top ↑ does nothing more
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(label()).toBe(name);
    await pickClick(document.querySelector('[data-pick-label]')!);
    const firstLine = `Pharos · ${latest!.projects.find((p) => p.id === 'prj_permit')!.name} › ${name}`;
    expect(clipboard().split('\n')[0]).toBe(firstLine);
    expect(clipboard()).toContain(`  - Task "${item.title}"`);
    expect(picking()).toBe(false);
  });

  it('on the map, ↑ widens a task row to its pile and copies the pile with what it holds; ↓ narrows back', async () => {
    window.localStorage.setItem(MAP_LIST_KEY, '1');
    try {
      renderAt('/projects/prj_permit?stage=stg_prm_1');
      let row = document.querySelector<HTMLElement>('[data-map-list-task]');
      if (!row) {
        const phase = document.querySelector<HTMLElement>('[data-map-phase]')!;
        fireEvent.click(phase);
        row = document.querySelector<HTMLElement>('[data-map-list-task]');
      }
      expect(row).toBeTruthy();
      const pile = row!.closest<HTMLElement>('[data-map-list-pile]')!;
      const id = row!.getAttribute('data-map-list-task')!;
      fireEvent.click(pickButton());
      fireEvent.pointerMove(row!);
      const label = () => document.querySelector('[data-pick-label]')!;
      const title = latest!.items.find((i) => i.id === id)!.title;
      expect(label().textContent!.endsWith(`› ${title}`)).toBe(true);
      expect(label().getAttribute('title')).toBe('↑ wider · ↓ narrower');
      fireEvent.keyDown(window, { key: 'ArrowUp' });
      expect(label().textContent).toBe(pile.getAttribute('aria-label'));
      fireEvent.keyDown(window, { key: 'ArrowDown' });
      expect(label().textContent!.endsWith(`› ${title}`)).toBe(true);
      fireEvent.keyDown(window, { key: 'ArrowUp' });
      // Moving inside the pile keeps it; the click copies the pile, not the row under the pointer
      fireEvent.pointerMove(row!);
      await pickClick(row!);
      const keys = [...pile.querySelectorAll('[data-map-list-task]')].map((e) => `task:${e.getAttribute('data-map-list-task')}`);
      const expected = screenGroupText(latest!, buildFinderIndex(latest!), { name: pile.getAttribute('aria-label')!, keys, projectId: 'prj_permit' }, ORIGIN, '/projects/prj_permit');
      expect(clipboard()).toBe(expected);
      expect(clipboard()).toContain(`Holds:\n  - Task "${title}"`);
      expect(clipboard().split('\n')[0]).toBe(`Pharos · ${latest!.projects.find((p) => p.id === 'prj_permit')!.name} › ${pile.getAttribute('aria-label')}`);
    } finally {
      window.localStorage.removeItem(MAP_LIST_KEY);
    }
  });
});

describe('Unified copy-reference icon convention across surfaces', () => {
  it('ReportReaderPage exposes both 1-click Copy reference (Copy icon) and URL-only Copy report link (Link2 icon)', async () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow');
    const copyRefBtn = document.querySelector<HTMLButtonElement>('[data-copy-reference="report"]')!;
    const copyLinkBtn = document.querySelector<HTMLButtonElement>('[data-copy-report-link]')!;
    expect(copyRefBtn).toBeTruthy();
    expect(copyLinkBtn).toBeTruthy();
    expect(copyRefBtn.getAttribute('data-copy-icon')).toBe('copy');
    expect(copyRefBtn.getAttribute('aria-label')).toBe('Copy reference');
    expect(copyLinkBtn.getAttribute('data-copy-icon')).toBe('link');
    expect(copyLinkBtn.getAttribute('aria-label')).toBe('Copy report link');
    // Both header icon buttons must keep grid centering (`sm:inline-grid`) so icons stay dead-center in their bounding boxes
    expect(copyRefBtn.className).toContain('sm:inline-grid');
    expect(copyRefBtn.className).not.toContain('sm:inline-flex');
    expect(copyLinkBtn.className).toContain('sm:inline-grid');
    expect(copyLinkBtn.className).not.toContain('sm:inline-flex');
    expect(pickButton().getAttribute('data-copy-icon')).toBe('pick');

    await act(async () => {
      fireEvent.click(copyRefBtn);
    });
    expect(clipboard()).toBe(ref('report', 'doc_prm_escrow'));
    expect(copyRefBtn.hasAttribute('data-copied')).toBe(true);
  });
});
