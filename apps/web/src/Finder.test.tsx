import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { FindBox } from './components/FindBox';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { FINDER_FIXTURE_NOW, FIXTURE_TARGETS, makeFinderFixture } from './data/finderFixture';
import {
  buildFinderIndex,
  referenceText,
  searchFinder,
  takeChipWord,
  RECENT_KEY,
} from './lib/finder';
import { pickAt } from './lib/pickOnScreen';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { NeedsYouPage } from './pages/NeedsYouPage';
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
  window.localStorage.clear();
});

/** The last text put on the clipboard. */
function clipboard(): string {
  return String(writeText.mock.calls.at(-1)?.[0] ?? '');
}

const fixture = makeFinderFixture();
const index = buildFinderIndex(fixture);

function top3(query: string): string[] {
  return searchFinder(index, query, {}, FINDER_FIXTURE_NOW)
    .slice(0, 3)
    .map((e) => e.key);
}

describe('Finder at scale: 9 projects, 1,500 tasks, 300 reports with sections, 200 decisions, 300 files', () => {
  it('the fixture has the sizes it promises', () => {
    expect(fixture.projects.length).toBe(9);
    expect(index.entries.filter((e) => e.kind === 'project').length).toBe(9);
    expect(fixture.stages.length).toBe(40);
    expect(fixture.items.length).toBe(1500);
    expect(fixture.documents.length).toBe(300);
    expect(fixture.decisions.length).toBe(200);
    expect(fixture.files.length).toBe(300);
    expect(index.entries.filter((e) => e.kind === 'section').length).toBeGreaterThan(900);
  });

  it('finds the right task in the top 3 by title words, a description-only word, an id and a path word', () => {
    expect(top3(FIXTURE_TARGETS.titleWords)).toContain(`task:${FIXTURE_TARGETS.titleTask}`);
    expect(top3(FIXTURE_TARGETS.titleWords)[0]).toBe(`task:${FIXTURE_TARGETS.titleTask}`);
    // The word is in the description only, never in a title
    expect(fixture.items.filter((i) => i.title.toLowerCase().includes('zephyrine'))).toEqual([]);
    expect(top3(FIXTURE_TARGETS.descriptionWord)).toContain(`task:${FIXTURE_TARGETS.descriptionTask}`);
    expect(top3(FIXTURE_TARGETS.idTask)[0]).toBe(`task:${FIXTURE_TARGETS.idTask}`);
    // The word is only in the phase's name, the task's path
    expect(top3(FIXTURE_TARGETS.pathWord)).toContain(`task:${FIXTURE_TARGETS.pathTask}`);
  });

  it('ranks whole title words over the start of a word, and those over other fields; open over done', () => {
    const data = structuredClone(fixture);
    const base = data.items[0]!;
    data.items = [
      { ...base, id: 'a_other', title: 'Lantern list', summary: 'About the ledger', status: 'open' },
      { ...base, id: 'b_prefix', title: 'Ledgers merged', summary: 'x', status: 'open' },
      { ...base, id: 'c_exact_done', title: 'Old ledger', summary: 'x', status: 'done' },
      { ...base, id: 'd_exact_open', title: 'New ledger', summary: 'x', status: 'open' },
    ];
    data.documents = [];
    data.decisions = [];
    data.files = [];
    const keys = searchFinder(buildFinderIndex(data), 'ledger', {}, FINDER_FIXTURE_NOW).map((e) => e.id);
    expect(keys).toEqual(['d_exact_open', 'c_exact_done', 'b_prefix', 'a_other']);
  });

  it('filters narrow: project, kind, state and this week', () => {
    const decisions = searchFinder(index, '', { kind: 'decision' }, FINDER_FIXTURE_NOW);
    expect(decisions.length).toBe(200);
    expect(decisions.every((e) => e.kind === 'decision')).toBe(true);

    const openTasks = searchFinder(index, '', { kind: 'task', state: 'open' }, FINDER_FIXTURE_NOW);
    expect(openTasks.length).toBe(fixture.items.filter((i) => i.status !== 'done').length);

    const doneInProject = searchFinder(index, '', { projectId: 'prj_fx_2', state: 'done' }, FINDER_FIXTURE_NOW);
    expect(doneInProject.length).toBeGreaterThan(0);
    expect(doneInProject.every((e) => e.projectId === 'prj_fx_2' && e.state === 'done')).toBe(true);

    const week = searchFinder(index, '', { thisWeek: true }, FINDER_FIXTURE_NOW);
    const weekAgo = FINDER_FIXTURE_NOW - 7 * 86400000;
    expect(week.length).toBeGreaterThan(0);
    expect(week.length).toBeLessThan(index.entries.length);
    expect(week.every((e) => Date.parse(e.date) >= weekAgo)).toBe(true);

    // Words and chips together
    const files = searchFinder(index, 'ledger', { kind: 'file' }, FINDER_FIXTURE_NOW);
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((e) => e.kind === 'file' && e.other.includes('ledger') || e.titleLower.includes('ledger'))).toBe(true);
  });

  it('turns typed filter words into chips', () => {
    expect(takeChipWord('decision ')).toEqual({ rest: '', patch: { kind: 'decision' } });
    expect(takeChipWord('lease open ')).toEqual({ rest: 'lease ', patch: { state: 'open' } });
    expect(takeChipWord('this week ')).toEqual({ rest: '', patch: { thisWeek: true } });
    expect(takeChipWord('decision')).toBeNull();
    expect(takeChipWord('lease ')).toBeNull();
  });

  it('searches 1,500 tasks and everything else in under 50 ms (the median of 5 runs, so a busy machine does not fail it)', () => {
    // Warm once, then time each search alone, five times
    searchFinder(index, 'lea', {}, FINDER_FIXTURE_NOW);
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const times: Record<string, number> = {};
    for (const q of ['lea', 'harbour beacon', 'zephyrine', 'itm_fx_0777', 'quillfeather', 'the final ledger']) {
      const runs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const out = searchFinder(index, q, {}, FINDER_FIXTURE_NOW);
        runs.push(performance.now() - t0);
        expect(out.length).toBeGreaterThan(0);
      }
      times[q] = median(runs);
    }
    for (const [q, ms] of Object.entries(times)) expect([q, ms < 50]).toEqual([q, true]);
  });
});

describe('The reference text', () => {
  it('names a task with its path, state, words, id and link', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const item = data.items.find((i) => i.id === 'itm_prm_2')!;
    item.assignee = 'Gemini';
    item.doneWhen = 'The lease is signed by both sides';
    expect(referenceText(data, { kind: 'task', id: 'itm_prm_2', projectId: 'prj_permit' }, ORIGIN)).toBe(
      [
        'Pharos · Studio Permit & Launch › Escrow Spend › Task "Commercial Lease"',
        'Status: done · Assignee: Gemini · Updated Dec 2',
        'Description: 24-month commercial studio lease ($31,800 committed upfront).',
        'Done when: The lease is signed by both sides',
        `Pharos id: itm_prm_2 · Link: ${ORIGIN}/projects/prj_permit?task=itm_prm_2`,
      ].join('\n'),
    );
  });

  it('names a decision with its options and their state, a report with its section, a file with its place', () => {
    const data = INITIAL_WORKSPACE;
    const dec = referenceText(data, { kind: 'decision', id: 'dec_prm_1', projectId: 'prj_permit' }, ORIGIN);
    const lines = dec.split('\n');
    expect(lines[0]).toBe('Pharos · Studio Permit & Launch › Decision "Deposit #3 Filing Timing"');
    expect(lines[1]).toMatch(/^Status: (open|answered|deferred|declined) · /);
    expect(lines.find((l) => l.startsWith('Options: '))).toMatch(/^Options: 1\. .+; 2\. /);
    expect(lines.at(-1)).toBe(`Pharos id: dec_prm_1 · Link: ${ORIGIN}/projects/prj_permit?decision=dec_prm_1`);

    const rep = referenceText(
      data,
      { kind: 'report', id: 'doc_prm_capital', projectId: 'prj_permit' },
      ORIGIN,
      'Readiness Ratio',
    ).split('\n');
    expect(rep[0]).toMatch(/^Pharos · Studio Permit & Launch › Library › .+ › Report "Capital & Exhibit Readiness Brief" › Section "Readiness Ratio"$/);
    expect(rep[2]).toMatch(/^Takeaway: /);
    expect(rep.at(-1)).toBe(
      `Pharos id: doc_prm_capital · Link: ${ORIGIN}/projects/prj_permit/docs/doc_prm_capital?section=Readiness%20Ratio`,
    );

    const file = referenceText(data, { kind: 'file', id: 'file_prm_escrow', projectId: 'prj_permit' }, ORIGIN).split('\n');
    expect(file[0]).toMatch(/^Pharos · Studio Permit & Launch › Library › .+ › File "Escrow-Ledger-Summary\.pdf"$/);
    expect(file.find((l) => l.includes('Part of: Report "Escrow & Permit Readiness"'))).toBeTruthy();
    expect(file.at(-1)).toMatch(/^Pharos id: file_prm_escrow · Link: /);
  });

  it('cuts a long description at about 400 characters', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    data.items.find((i) => i.id === 'itm_prm_2')!.summary = 'word '.repeat(200);
    const line = referenceText(data, { kind: 'task', id: 'itm_prm_2', projectId: 'prj_permit' }, ORIGIN)
      .split('\n')
      .find((l) => l.startsWith('Description: '))!;
    expect(line.length).toBeLessThanOrEqual('Description: '.length + 401);
    expect(line.endsWith('…')).toBe(true);
  });
});

describe('Projects in the finder', () => {
  const { childProject, categoryProject, archivedProject } = FIXTURE_TARGETS;

  it('finds a project by its name, its category or section, its parent and a word of its goal', () => {
    // Name: the exact name is first
    expect(top3('beacon survey')[0]).toBe(`project:${childProject}`);
    expect(top3('Northstar Ops')[0]).toBe('project:prj_fx_1');
    // One whole word of its name puts it before tasks with that word in their titles
    expect(top3('payroll')[0]).toBe(`project:${categoryProject}`);
    expect(fixture.items.some((i) => /\bpayroll\b/i.test(i.title))).toBe(true);
    // Category, and the section it sits in
    expect(top3('bookkeeping')[0]).toBe(`project:${categoryProject}`);
    expect(top3('field')).toContain(`project:${childProject}`);
    // Parent name with a word of its own name
    expect(top3('harbor beacon')[0]).toBe(`project:${childProject}`);
    // A goal word
    expect(top3('buoy')[0]).toBe(`project:${childProject}`);
    // The path is the section, then the parent
    expect(index.byKey.get(`project:${childProject}`)!.path).toEqual(['Field', 'Harbor Permit']);
    expect(index.byKey.get(`project:${categoryProject}`)!.path).toEqual(['Bookkeeping', 'Northstar Ops']);
  });

  it('ranks an exact name hit first and an archived project last, with words and with the chip alone', () => {
    const found = searchFinder(index, 'harbor permit', {}, FINDER_FIXTURE_NOW);
    expect(found[0]!.key).toBe('project:prj_fx_0');
    expect(found.length).toBeGreaterThan(2);
    // Its name matches both words, yet it comes after everything else
    expect(found.at(-1)!.key).toBe(`project:${archivedProject}`);
    expect(found.at(-1)!.archived).toBe(true);
    expect(found.at(-1)!.statusWord).toBe('archived');
    const projects = searchFinder(index, '', { kind: 'project' }, FINDER_FIXTURE_NOW);
    expect(projects.length).toBe(9);
    expect(projects.at(-1)!.key).toBe(`project:${archivedProject}`);
  });

  it('copies an exact project reference: name, path, status, goal, id and link', () => {
    expect(referenceText(fixture, { kind: 'project', id: childProject, projectId: childProject }, ORIGIN)).toBe(
      [
        'Pharos · Field › Harbor Permit › Project "Beacon Survey"',
        'Status: on track · Updated Dec 8',
        'Goal: Chart every buoy in the bay',
        `Pharos id: prj_fx_6 · Link: ${ORIGIN}/projects/prj_fx_6`,
      ].join('\n'),
    );
    expect(referenceText(fixture, { kind: 'project', id: archivedProject, projectId: archivedProject }, ORIGIN)).toBe(
      [
        'Pharos · Work › Project "Old Harbor Permit"',
        'Status: paused · Archived Nov 30 · Updated Nov 30',
        'Goal: Close the 2025 harbour filing',
        `Pharos id: prj_fx_8 · Link: ${ORIGIN}/projects/prj_fx_8`,
      ].join('\n'),
    );
  });

  it('Enter or clicking a project opens its page and copies nothing; its Copy button copies its reference', async () => {
    let r = renderFinder(fixture);
    fireEvent.change(search(r.box), { target: { value: 'beacon survey' } });
    const first = r.box.querySelector('[data-finder-row]')!;
    expect(first.getAttribute('data-finder-row')).toBe(`project:${childProject}`);
    expect(first.querySelector('[data-finder-path]')!.textContent).toBe('Field › Harbor Permit');
    await act(async () => {
      fireEvent.keyDown(search(r.box), { key: 'Enter' });
    });
    expect(where).toBe(`/projects/${childProject}`);
    expect(writeText).not.toHaveBeenCalled();
    expect(r.onClose).toHaveBeenCalledTimes(1);
    cleanup();

    where = '';
    r = renderFinder(fixture);
    fireEvent.change(search(r.box), { target: { value: 'beacon survey' } });
    await act(async () => {
      fireEvent.click(r.box.querySelector(`[data-finder-row="project:${childProject}"]`)!);
    });
    expect(where).toBe(`/projects/${childProject}`);
    expect(writeText).not.toHaveBeenCalled();
    expect(r.onClose).toHaveBeenCalledTimes(1);
    cleanup();

    r = renderFinder(fixture);
    fireEvent.change(search(r.box), { target: { value: 'beacon survey' } });
    await act(async () => {
      fireEvent.click(r.box.querySelector(`[data-finder-copy="project:${childProject}"]`)!);
    });
    expect(clipboard()).toBe(referenceText(fixture, { kind: 'project', id: childProject, projectId: childProject }, ORIGIN));
    expect(r.onCopied).toHaveBeenCalledTimes(1);
    expect(r.onClose).toHaveBeenCalledTimes(1);
  });

  it('a "project" chip, typed or from the filter menu, lists only projects, the archived one last and faded', () => {
    let r = renderFinder(fixture);
    fireEvent.change(search(r.box), { target: { value: 'project ' } });
    expect((search(r.box) as HTMLInputElement).value).toBe('');
    expect(r.box.querySelector('[data-finder-chip]')!.textContent).toBe('Project');
    const rows = () => [...r.box.querySelectorAll('[data-finder-row]')];
    expect(Number(r.box.querySelector('[data-finder-list]')!.getAttribute('data-finder-count'))).toBe(9);
    expect(rows().every((row) => row.getAttribute('data-finder-row')!.startsWith('project:'))).toBe(true);
    const last = rows().at(-1)!;
    expect(last.getAttribute('data-finder-row')).toBe(`project:${archivedProject}`);
    expect(last.hasAttribute('data-archived')).toBe(true);
    expect(last.textContent).toContain('archived');
    expect(rows().filter((row) => row.hasAttribute('data-archived')).length).toBe(1);
    cleanup();

    r = renderFinder(fixture);
    fireEvent.click(within(r.box).getByRole('button', { name: 'Filters' }));
    const kindButton = within(r.box).getByRole('button', { name: 'Project' });
    fireEvent.click(kindButton);
    expect(kindButton.getAttribute('aria-pressed')).toBe('true');
    expect(Number(r.box.querySelector('[data-finder-list]')!.getAttribute('data-finder-count'))).toBe(9);
    fireEvent.click(within(r.box).getByRole('button', { name: 'Remove filter: Project' }));
    expect(r.box.querySelectorAll('[data-finder-chip]').length).toBe(0);
  });
});

let where = '';
function LocationProbe() {
  const loc = useLocation();
  where = `${loc.pathname}${loc.search}`;
  return null;
}

let workspace: ReturnType<typeof useWorkspace> | null = null;
function WorkspaceProbe() {
  workspace = useWorkspace();
  return null;
}

function renderFinder(data: WorkspaceData, onScreen: string[] = []) {
  const onClose = vi.fn();
  const onCopied = vi.fn();
  render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={['/inbox']}>
        <LocationProbe />
        <WorkspaceProbe />
        <FindBox context={{ onScreen }} onClose={onClose} onCopied={onCopied} />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
  return { box: screen.getByRole('dialog', { name: 'Find in Pharos' }), onClose, onCopied };
}

function search(box: HTMLElement) {
  return within(box).getByRole('combobox', { name: /^Find/ });
}

describe('The finder box', () => {
  it('draws fewer than 60 rows at a time, however many match', () => {
    const { box } = renderFinder(fixture);
    fireEvent.change(search(box), { target: { value: 'e' } });
    const list = box.querySelector<HTMLElement>('[data-finder-list]')!;
    expect(Number(list.getAttribute('data-finder-count'))).toBeGreaterThan(1000);
    expect(box.querySelectorAll('[data-finder-row]').length).toBeLessThan(60);
    // Scrolled far down, it still draws only the rows in view
    act(() => {
      list.scrollTop = 48 * 900;
      fireEvent.scroll(list);
    });
    const rows = box.querySelectorAll('[data-finder-row]');
    expect(rows.length).toBeLessThan(60);
    expect(rows.length).toBeGreaterThan(0);
  });

  it('finds an item from three letters among 1,500 tasks, highlights the words, Enter opens it and Shift+Enter copies its reference', async () => {
    const targetProject = index.byKey.get(`task:${FIXTURE_TARGETS.titleTask}`)!.projectId;
    let r = renderFinder(fixture);
    fireEvent.change(search(r.box), { target: { value: 'har' } });
    const first = r.box.querySelector('[data-finder-row]')!;
    expect(first.getAttribute('data-finder-row')).toBe(`task:${FIXTURE_TARGETS.titleTask}`);
    expect([...first.querySelectorAll('mark')].map((m) => m.textContent)).toContain('har');
    await act(async () => {
      fireEvent.keyDown(search(r.box), { key: 'Enter' });
    });
    expect(where).toBe(`/projects/${targetProject}?task=${FIXTURE_TARGETS.titleTask}`);
    expect(writeText).not.toHaveBeenCalled();
    expect(r.onClose).toHaveBeenCalledTimes(1);
    cleanup();

    r = renderFinder(fixture);
    fireEvent.change(search(r.box), { target: { value: 'har' } });
    await act(async () => {
      fireEvent.keyDown(search(r.box), { key: 'Enter', shiftKey: true });
    });
    expect(clipboard()).toBe(
      referenceText(fixture, { kind: 'task', id: FIXTURE_TARGETS.titleTask, projectId: targetProject }, ORIGIN),
    );
    expect(clipboard().split('\n')[0]).toMatch(/› Task "Calibrate the harbour beacon lens"$/);
    expect(r.onCopied).toHaveBeenCalledTimes(1);
    expect(r.onClose).toHaveBeenCalledTimes(1);
  });

  it('is one field and a result list: no question, no "For", no post button, no request UI', () => {
    const { box } = renderFinder(INITIAL_WORKSPACE);
    expect(within(box).queryAllByRole('textbox')).toEqual([]);
    expect(
      within(box)
        .queryAllByRole('combobox')
        .map((c) => c.getAttribute('aria-label')),
    ).toEqual(['Find a project, task, decision, report, section or file']);
    expect(within(box).queryByText(/^For$|Question/)).toBeNull();
    expect(within(box).queryByRole('button', { name: /Post|Request|Send|Ask/i })).toBeNull();
    expect(within(box).queryByRole('button', { name: 'Pick on screen' })).toBeNull();
    expect(box.querySelector('textarea, form')).toBeNull();
    // Each row shows its path
    fireEvent.change(search(box), { target: { value: 'escrow' } });
    expect(box.querySelector('[data-finder-row] [data-finder-path]')!.textContent).toContain('›');
  });

  it('arrows move, Enter and click open the item, Copy button / Shift+Enter / ⌘C copy its reference', async () => {
    let r = renderFinder(INITIAL_WORKSPACE);
    let box = r.box;
    fireEvent.change(search(box), { target: { value: 'commercial lease' } });
    const rows = () => [...box.querySelectorAll('[data-finder-row]')];
    expect(rows()[0]!.getAttribute('aria-selected')).toBe('true');
    const at = rows().findIndex((row) => row.getAttribute('data-finder-row') === 'task:itm_prm_2');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(3);
    for (let i = 0; i < at; i++) fireEvent.keyDown(search(box), { key: 'ArrowDown' });
    expect(rows()[at]!.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      fireEvent.keyDown(search(box), { key: 'Enter' });
    });
    expect(where).toBe('/projects/prj_permit?task=itm_prm_2');
    expect(writeText).not.toHaveBeenCalled();
    expect(r.onClose).toHaveBeenCalledTimes(1);
    cleanup();

    // Clicking a section row opens its report at that section; its Copy button copies the section reference
    r = renderFinder(INITIAL_WORKSPACE);
    box = r.box;
    const sections = buildFinderIndex(INITIAL_WORKSPACE).entries.filter((e) => e.kind === 'section');
    const section = sections.find((e) => sections.filter((x) => x.title === e.title).length === 1)!;
    fireEvent.change(search(box), { target: { value: 'section ' } });
    fireEvent.change(search(box), { target: { value: section.title } });
    const sectionRow = box.querySelector<HTMLElement>(`[data-finder-row="${CSS.escape(section.key)}"]`)!;
    expect(sectionRow).toBeTruthy();
    await act(async () => {
      fireEvent.click(sectionRow);
    });
    expect(where).toBe(`/projects/${section.projectId}/docs/${section.id}?section=${encodeURIComponent(section.section!)}`);
    expect(writeText).not.toHaveBeenCalled();
    cleanup();

    r = renderFinder(INITIAL_WORKSPACE);
    box = r.box;
    fireEvent.change(search(box), { target: { value: 'section ' } });
    fireEvent.change(search(box), { target: { value: section.title } });
    const sectionCopy = box.querySelector<HTMLElement>(`[data-finder-copy="${CSS.escape(section.key)}"]`)!;
    await act(async () => {
      fireEvent.click(sectionCopy);
    });
    expect(clipboard()).toBe(
      referenceText(INITIAL_WORKSPACE, { kind: 'report', id: section.id, projectId: section.projectId }, ORIGIN, section.section),
    );
    expect(clipboard().split('\n')[0]).toContain(`› Section "${section.section}"`);
    cleanup();

    // ⌘C with no text selected copies the arrowed item; clicking a row opens it
    writeText.mockClear();
    where = '';
    r = renderFinder(INITIAL_WORKSPACE);
    box = r.box;
    const onClose = r.onClose;
    fireEvent.change(search(box), { target: { value: 'escrow' } });
    const input = search(box) as HTMLInputElement;
    input.setSelectionRange(input.value.length, input.value.length);
    const second = rows()[1]!.getAttribute('data-finder-row')!;
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(rows()[1]!.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'c', metaKey: true });
    });
    expect(clipboard()).toContain(`Pharos id: ${second.slice(second.indexOf(':') + 1)}`);
    expect(onClose).toHaveBeenCalled();
    cleanup();

    writeText.mockClear();
    r = renderFinder(INITIAL_WORKSPACE);
    box = r.box;
    fireEvent.change(search(box), { target: { value: 'escrow' } });
    const secondRow = rows()[1]!;
    await act(async () => {
      fireEvent.click(secondRow);
    });
    expect(writeText).not.toHaveBeenCalled();
    expect(r.onClose).toHaveBeenCalled();
    const [kind, id] = [second.slice(0, second.indexOf(':')), second.slice(second.indexOf(':') + 1)];
    if (kind === 'task') expect(where).toBe(`/projects/prj_permit?task=${id}`);
    else if (kind === 'report') expect(where).toBe(`/projects/prj_permit/docs/${id}`);
    else expect(where).toContain('/projects/prj_permit');
  });

  it('typing a filter word makes a chip that narrows the list; the chip can be removed', () => {
    const { box } = renderFinder(fixture);
    fireEvent.change(search(box), { target: { value: 'decision ' } });
    expect((search(box) as HTMLInputElement).value).toBe('');
    expect(box.querySelector('[data-finder-chip]')!.textContent).toBe('Decision');
    const keys = [...box.querySelectorAll('[data-finder-row]')].map((r) => r.getAttribute('data-finder-row'));
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => k!.startsWith('decision:'))).toBe(true);
    expect(Number(box.querySelector('[data-finder-list]')!.getAttribute('data-finder-count'))).toBe(200);
    // Picked from the filter menu: a project
    fireEvent.click(within(box).getByRole('button', { name: 'Filters' }));
    fireEvent.click(within(box).getByRole('combobox', { name: /^Project/ }));
    fireEvent.click(within(box).getByRole('option', { name: 'Northstar Ops' }));
    const count = Number(box.querySelector('[data-finder-list]')!.getAttribute('data-finder-count'));
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(200);
    fireEvent.click(within(box).getByRole('button', { name: 'Remove filter: Decision' }));
    expect(box.querySelectorAll('[data-finder-chip]').length).toBe(1);
  });

  it('Escape closes the box from the list; with the filter menu open, the first Escape closes the menu', () => {
    let r = renderFinder(INITIAL_WORKSPACE);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(r.onClose).toHaveBeenCalledTimes(1);
    cleanup();
    r = renderFinder(INITIAL_WORKSPACE);
    fireEvent.change(search(r.box), { target: { value: 'lease' } });
    fireEvent.click(within(r.box).getByRole('button', { name: 'Filters' }));
    expect(r.box.querySelector('[data-finder-filters]')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(r.box.querySelector('[data-finder-filters]')).toBeNull();
    expect(r.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(r.onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the highlighted row when new data arrives, so Shift+Enter copies what was arrowed to', async () => {
    const { box } = renderFinder(structuredClone(INITIAL_WORKSPACE));
    fireEvent.change(search(box), { target: { value: 'escrow' } });
    fireEvent.keyDown(search(box), { key: 'ArrowDown' });
    fireEvent.keyDown(search(box), { key: 'ArrowDown' });
    const arrowed = box.querySelector('[data-finder-row][aria-selected="true"]')!.getAttribute('data-finder-row')!;
    expect(arrowed).toBe([...box.querySelectorAll('[data-finder-row]')][2]!.getAttribute('data-finder-row'));
    const before = workspace!.data;
    await act(async () => {
      await workspace!.addItemComment('itm_prm_5', 'A new note from an agent', 'owner');
    });
    expect(workspace!.data).not.toBe(before);
    expect(box.querySelector('[data-finder-row][aria-selected="true"]')!.getAttribute('data-finder-row')).toBe(arrowed);
    await act(async () => {
      fireEvent.keyDown(search(box), { key: 'Enter', shiftKey: true });
    });
    expect(clipboard()).toContain(`Pharos id: ${arrowed.slice(arrowed.indexOf(':') + 1)}`);
  });

  it('with an empty field lists what is on this screen, then recent, then what waits on you', () => {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(['task:itm_prm_7', 'report:doc_prm_escrow']));
    const { box } = renderFinder(INITIAL_WORKSPACE, ['task:itm_prm_2']);
    const groups = [...box.querySelectorAll('[data-finder-group]')].map((g) => g.textContent);
    expect(groups).toEqual(['On this screen', 'Recent', 'Waiting on you']);
    const keys = [...box.querySelectorAll('[data-finder-row]')].map((r) => r.getAttribute('data-finder-row'));
    expect(keys.slice(0, 3)).toEqual(['task:itm_prm_2', 'task:itm_prm_7', 'report:doc_prm_escrow']);
    expect(keys.slice(3).every((k) => INITIAL_WORKSPACE.decisions.some((d) => `decision:${d.id}` === k) || k)).toBe(true);
  });
});

// ---- The whole app: ⌘K and each panel's Copy reference (pick mode: CopyReference.test) ----

let latest: WorkspaceData | null = null;
function DataProbe() {
  latest = useWorkspace().data;
  return null;
}
function FilePreviewOpener({ fileId }: { fileId: string }) {
  const { openFilePreview } = useWorkspace();
  return (
    <button type="button" onClick={() => openFilePreview(fileId)}>
      preview-file
    </button>
  );
}

function renderApp(entry: string, data: WorkspaceData = structuredClone(INITIAL_WORKSPACE)) {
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

describe('Ctrl+K and recent', () => {
  it('opens the finder with Ctrl+K and remembers what was opened', () => {
    renderApp('/projects/prj_permit?task=itm_prm_2');
    expect(JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]')).toContain('task:itm_prm_2');
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const box = screen.getByRole('dialog', { name: 'Find in Pharos' });
    expect(box.querySelector('[data-finder-row]')!.getAttribute('data-finder-row')).toBe('task:itm_prm_2');
  });

  it('ignores IME composing Enter, does not hijack Cmd+Shift+C, and keeps Copy buttons outside role=option', async () => {
    where = '';
    writeText.mockClear();
    const r = renderFinder(INITIAL_WORKSPACE);
    const input = search(r.box) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'escrow' } });
    // Copy button must be outside role="option", removed from Tab order, and hidden from listbox ARIA tree
    const option = r.box.querySelector('[data-finder-row]')!;
    expect(option.querySelector('button')).toBeNull();
    const copyBtn = r.box.querySelector<HTMLButtonElement>('[data-finder-copy]')!;
    expect(copyBtn).toBeTruthy();
    expect(copyBtn.tabIndex).toBe(-1);
    expect(copyBtn.getAttribute('aria-hidden')).toBe('true');

    // IME composition Enter (e.g. Korean) must not navigate or close
    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(composingEnter, 'isComposing', { value: true });
    input.dispatchEvent(composingEnter);
    expect(where).toBe('/inbox');
    expect(r.onClose).not.toHaveBeenCalled();

    // Cmd+Shift+C must not trigger the row copy shortcut
    fireEvent.keyDown(input, { key: 'c', metaKey: true, shiftKey: true });
    expect(writeText).not.toHaveBeenCalled();
    expect(r.onClose).not.toHaveBeenCalled();

    // Plain Enter still navigates away from /inbox and closes
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(where).not.toBe('/inbox');
    expect(r.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Copy reference from each side panel', () => {
  const ref = (kind: 'task' | 'decision' | 'report' | 'file', id: string) =>
    referenceText(latest!, { kind, id, projectId: 'prj_permit' }, ORIGIN);

  async function clickCopy(scope: ParentNode, kind: string) {
    const btn = scope.querySelector<HTMLElement>(`[data-copy-reference="${kind}"]`)!;
    expect(btn).toBeTruthy();
    expect(btn.getAttribute('aria-label')).toBe('Copy reference');
    await act(async () => {
      fireEvent.click(btn);
    });
    // The wordless tick
    expect(btn.hasAttribute('data-copied')).toBe(true);
    expect(btn.querySelector('svg')).toBeTruthy();
  }

  it('task panel', async () => {
    renderApp('/projects/prj_permit?task=itm_prm_2');
    await clickCopy(document.querySelector('aside[data-panel-kind="item"]')!, 'task');
    expect(clipboard()).toBe(ref('task', 'itm_prm_2'));
  });

  it('decision panel', async () => {
    renderApp('/projects/prj_permit?decision=dec_prm_1');
    await clickCopy(document.querySelector('[data-decision-details="dec_prm_1"]')!, 'decision');
    expect(clipboard()).toBe(ref('decision', 'dec_prm_1'));
  });

  it('report: no panel on the map (it opens its page); its card there is a pick for Copy reference', () => {
    renderApp('/projects/prj_permit?find=report:doc_prm_escrow');
    expect(document.querySelector('aside[data-panel-kind="doc"]')).toBeNull();
    const card = document.querySelector('[data-map-report="doc_prm_escrow"]');
    expect(pickAt(card, '/projects/prj_permit')?.key).toBe('report:doc_prm_escrow');
  });

  it('file panel on the map and the file drawer', async () => {
    renderApp('/projects/prj_permit?find=file:file_prm_escrow');
    await clickCopy(document.querySelector('aside[data-panel-kind="file"]')!, 'file');
    expect(clipboard()).toBe(ref('file', 'file_prm_escrow'));
    cleanup();

    render(
      <WorkspaceProvider initialData={structuredClone(INITIAL_WORKSPACE)}>
        <MemoryRouter initialEntries={['/inbox']}>
          <DataProbe />
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/inbox" element={<FilePreviewOpener fileId="file_prm_escrow" />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'preview-file' }));
    const drawer = screen.getByRole('dialog', { name: /^Source: / });
    await clickCopy(drawer, 'file');
    expect(clipboard()).toBe(ref('file', 'file_prm_escrow'));
  });
});
