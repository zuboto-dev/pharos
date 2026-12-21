import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { resolveProjectIcon, type WorkspaceData } from '@pharos/schema';
import { DecisionRow } from './components/DecisionRow';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { WorkspaceProvider } from './state/workspace';

/**
 * Inbox rows show the project's icon and name in one fixed-width slot, so every row's title starts
 * at the same place whatever the project's name. Long names are cut with an ellipsis and keep the
 * full name in a tooltip; the slot narrows on small screens.
 */

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const LONG_NAME = 'A Very Long Project Name That Would Push Every Title Out Of Line';
const SLOT_WIDTH = ['w-20', 'sm:w-32', 'lg:w-40'];

let where = '';
function Where() {
  where = `${useLocation().pathname}${useLocation().search}`;
  return null;
}

/** Sample data: one project renamed very long; a comment for the owner and an unread report. */
function inboxData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const dec = data.decisions.find((d) => d.status === 'open')!;
  data.projects.find((p) => p.id === dec.projectId)!.name = LONG_NAME;
  const item = data.items.find((i) => i.projectId === 'prj_permit')!;
  item.comments = [
    {
      id: 'c_slot',
      itemId: item.id,
      author: 'codex',
      to: 'owner',
      body: 'Ready for you',
      createdAt: '2026-12-08T10:00:00.000Z',
    },
  ];
  return data;
}

function renderInbox(data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={['/inbox']}>
        <Where />
        <Routes>
          <Route path="/inbox" element={<NeedsYouPage />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const rowsSelector = '[data-decision-row], [data-comment-row], [data-new-report-row]';

describe('Inbox: project name in a fixed-width slot', () => {
  it('every decision, comment and new-report row starts with the same fixed-width project slot', () => {
    const data = inboxData();
    renderInbox(data);
    const rows = Array.from(document.querySelectorAll<HTMLElement>(rowsSelector));
    expect(rows.some((r) => r.hasAttribute('data-decision-row'))).toBe(true);
    expect(rows.some((r) => r.hasAttribute('data-comment-row'))).toBe(true);
    expect(rows.some((r) => r.hasAttribute('data-new-report-row'))).toBe(true);

    const slotClasses = new Set<string>();
    for (const row of rows) {
      const slot = row.querySelector<HTMLElement>('[data-inbox-project]')!;
      expect(slot, 'each Inbox row has a project slot').toBeTruthy();
      const project = data.projects.find((p) => p.id === slot.getAttribute('data-inbox-project'))!;
      // Icon and name next to each other, the name cut with an ellipsis, the full name in the tooltip
      expect(slot.getAttribute('title')).toBe(project.name);
      // The project's own icon, first in the slot
      const icon = slot.firstElementChild as HTMLElement;
      expect(icon.getAttribute('data-project-icon')).toBe(resolveProjectIcon(project));
      expect(icon.getAttribute('data-project-accent')).toBe(project.accent);
      const name = slot.querySelector<HTMLElement>('[data-inbox-project-name]')!;
      expect(name.textContent).toBe(project.name);
      expect(name.className.split(/\s+/)).toEqual(expect.arrayContaining(['truncate', 'min-w-0']));
      // One fixed width, never grows or shrinks with the name, narrower on small screens
      const classes = slot.className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining([...SLOT_WIDTH, 'shrink-0']));
      expect(classes.some((c) => /^(flex-1|grow|w-auto|w-fit)$/.test(c))).toBe(false);
      slotClasses.add(slot.className);
    }
    // The same slot on every row, so the titles after it line up
    expect(slotClasses.size).toBe(1);
  });

  it('a long project name is shown cut, with its full name in the tooltip', () => {
    const data = inboxData();
    renderInbox(data);
    const longSlot = Array.from(document.querySelectorAll<HTMLElement>('[data-inbox-project]')).find(
      (s) => s.getAttribute('title') === LONG_NAME,
    )!;
    expect(longSlot).toBeTruthy();
    expect(longSlot.querySelector('[data-inbox-project-name]')!.className).toContain('truncate');
  });

  it('keeps the style rules: no pills, no corners, no bracket sizes, colour from tokens only', () => {
    renderInbox(inboxData());
    for (const slot of Array.from(document.querySelectorAll<HTMLElement>('[data-inbox-project]'))) {
      const all = [slot, ...Array.from(slot.querySelectorAll<HTMLElement>('*'))];
      for (const el of all) {
        const cls = typeof el.className === 'string' ? el.className : '';
        expect(cls).not.toMatch(/\brounded-(full|lg|xl|2xl|3xl)\b/);
        expect(cls).not.toMatch(/\[[^\]]*\]/);
        expect(cls).not.toMatch(/\b(bg|border)-(?!transparent)[a-z]+-\d{2,3}\b/);
      }
      const name = slot.querySelector<HTMLElement>('[data-inbox-project-name]')!;
      expect(name.getAttribute('style')).toMatch(/color:\s*var\(--mute\)/);
    }
  });

  it('the slot opens the same place as its row and stays out of the keyboard order', () => {
    renderInbox(inboxData());
    const row = document.querySelector<HTMLElement>('[data-new-report-row]')!;
    const docId = row.getAttribute('data-new-report-row')!;
    const slot = row.querySelector<HTMLAnchorElement>('[data-inbox-project]')!;
    expect(slot.tagName).toBe('A');
    expect(slot.getAttribute('tabindex')).toBe('-1');
    expect(slot.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(slot);
    expect(where).toContain(`/docs/${docId}`);
  });

  it('decision, comment and new-report rows share one leading structure: the slot first, then the title', () => {
    renderInbox(inboxData());
    const rows = Array.from(document.querySelectorAll<HTMLElement>(rowsSelector));
    const leading = new Set<string>();
    for (const row of rows) {
      // Nothing before the slot (no unread square pushing new-report titles 20px to the right)
      const first = row.firstElementChild as HTMLElement;
      expect(first.hasAttribute('data-inbox-project'), row.outerHTML.slice(0, 80)).toBe(true);
      // The row's own link comes right after the slot
      const next = first.nextElementSibling as HTMLElement;
      const link = next.tagName === 'A' ? next : next.querySelector('a')!;
      expect(link.tagName).toBe('A');
      leading.add(`${row.className.includes('gap-2') && row.className.includes('sm:gap-3')}|${first.className}`);
    }
    expect(leading.size).toBe(1);
    // A new report keeps its blue unread square, after the date at the end of the row
    const report = document.querySelector<HTMLElement>('[data-new-report-row]')!;
    expect(report.lastElementChild!.hasAttribute('data-unread-mark')).toBe(true);
  });

  it("every row's one keyboard stop is a link whose accessible name starts with the project name", () => {
    const data = inboxData();
    renderInbox(data);
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(rowsSelector))) {
      const slot = row.querySelector<HTMLElement>('[data-inbox-project]')!;
      const project = data.projects.find((p) => p.id === slot.getAttribute('data-inbox-project'))!;
      // The pointer-only copy in the slot is out of the Tab order and the reading order
      expect(slot.getAttribute('tabindex')).toBe('-1');
      expect(slot.getAttribute('aria-hidden')).toBe('true');
      const focusable = Array.from(row.querySelectorAll<HTMLElement>('a[href]')).filter(
        (a) => a.getAttribute('tabindex') !== '-1' && !a.closest('[aria-hidden="true"]'),
      );
      expect(focusable).toHaveLength(1);
      const link = focusable[0]!;
      const reader = link.querySelector<HTMLElement>('[data-inbox-project-reader]')!;
      expect(reader, 'the row link names its project for screen readers').toBeTruthy();
      expect(reader.className).toContain('sr-only');
      expect(reader.closest('[aria-hidden="true"]')).toBeNull();
      expect(link.textContent!.startsWith(`${project.name}: `)).toBe(true);
    }
  });

  it('a long answered outcome gives way to the title on small screens; "Answer" never shrinks', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const open = data.decisions.find((d) => d.status === 'open')!;
    const answered = {
      ...structuredClone(open),
      id: 'dec_answered_long',
      status: 'decided' as const,
      chosenOptionId: open.options[0]!.id,
    };
    render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter>
          <DecisionRow decision={answered} showProject />
          <DecisionRow decision={open} showProject />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const cls = (sel: string) => document.querySelector<HTMLElement>(sel)!.className.split(/\s+/);
    const title = cls(`[data-decision-row="${answered.id}"] [data-decision-row-title]`);
    // The title truncates cleanly on narrow mobile viewports (no 320px overflow) and keeps a floor from sm up
    expect(title).toEqual(expect.arrayContaining(['min-w-0', 'sm:min-w-40', 'flex-1', 'truncate']));
    const outcome = cls(`[data-decision-row="${answered.id}"] [data-decision-row-outcome]`);
    expect(outcome).toEqual(expect.arrayContaining(['min-w-0', 'shrink', 'truncate', 'max-w-[30%]', 'sm:max-w-[40%]']));
    expect(outcome).not.toContain('shrink-0');
    const answer = cls(`[data-decision-row="${open.id}"] [data-decision-row-outcome]`);
    expect(answer).toContain('shrink-0');
    // Date chip hides below sm so 320px mobile viewports keep generous room for project + title + outcome
    const dateWrapper = document.querySelector<HTMLElement>(
      `[data-decision-row="${answered.id}"] [data-date-chip]`,
    )?.parentElement;
    expect(dateWrapper?.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'sm:inline-flex']));
  });
});
