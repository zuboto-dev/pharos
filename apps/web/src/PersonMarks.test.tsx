import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { PICTURES_KEY, PICTURE_MAX_BYTES, personKind, savePicture } from './lib/people';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { WorkspaceProvider } from './state/workspace';

/**
 * People marks: the owner is a person icon, each agent its own small drawing, another agent a
 * bot, another person a plain person icon, each in a softly tinted circle; a picture set in this
 * browser takes its place. The name is in the tooltip and the accessible name, never a letter.
 */

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const at = '2026-12-08T10:00:00.000Z';

function peopleData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const four = data.items.find((i) => i.id === 'itm_prm_4')!;
  four.assignee = 'gemini';
  four.reviewers = ['owner', 'Claude', 'Alex Rivera'];
  four.createdBy = 'codex';
  four.comments = [
    { id: 'c1', itemId: four.id, author: 'claude', to: 'owner', body: 'Ready to look', createdAt: at },
    { id: 'c2', itemId: four.id, author: 'owner', to: 'all', body: 'Thanks', createdAt: at },
    { id: 'c3', itemId: four.id, author: 'Alex Rivera', body: 'Seen', createdAt: at },
  ];
  data.items.find((i) => i.id === 'itm_prm_3')!.assignee = 'Claude';
  data.items.find((i) => i.id === 'itm_prm_5')!.assignee = 'owner';
  return data;
}

function renderPage(data: WorkspaceData = peopleData()) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={['/projects/prj_permit']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** Every person mark on screen is an icon or a picture: no letter inside a circle, the name in its tooltip. */
function expectIconMarks(root: ParentNode) {
  const marks = [...root.querySelectorAll<HTMLElement>('[data-person-mark]')];
  expect(marks.length).toBeGreaterThan(0);
  for (const m of marks) {
    expect([m.getAttribute('title'), m.textContent]).toEqual([m.getAttribute('title'), '']);
    expect(m.getAttribute('title')).toBeTruthy();
    expect(m.querySelector('svg, img')).toBeTruthy();
  }
  for (const el of root.querySelectorAll<HTMLElement>('.rounded-full')) {
    expect(/^[A-Za-z]$/.test((el.textContent ?? '').trim())).toBe(false);
  }
  return marks;
}

describe('People marks instead of circled initials', () => {
  it('knows the owner, the three agents, another agent and another person, whatever the case', () => {
    expect(personKind('owner')).toBe('owner');
    expect(personKind('Claude')).toBe('claude');
    expect(personKind('claude')).toBe('claude');
    expect(personKind('Gemini')).toBe('gemini');
    expect(personKind('codex')).toBe('codex');
    expect(personKind('all')).toBe('agent');
    expect(personKind('otopus')).toBe('agent');
    expect(personKind('muno')).toBe('agent');
    expect(personKind('otopus:claude#7')).toBe('agent');
    expect(personKind('otopus:wo_a1b2')).toBe('agent');
    expect(personKind('claude-opus')).toBe('claude');
    expect(personKind('Helper', 'agent')).toBe('agent');
    expect(personKind('Alex Rivera')).toBe('person');
  });

  it('map cards, the list, task fields and the comment thread with its recipient list all show icons, with the name in the tooltip', () => {
    const { container } = renderPage();
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-phase="stg_prm_3"]')!);
    // Map cards
    const card = container.querySelector<HTMLElement>('[data-map-task="itm_prm_4"]')!;
    const assignee = card.querySelector<HTMLElement>('[data-assignee-mark="gemini"]')!;
    expect(assignee.getAttribute('data-person-mark')).toBe('gemini');
    expect(assignee.getAttribute('title')).toBe('Assigned to gemini');
    expect(assignee.getAttribute('aria-label')).toBe('Assigned to gemini');
    expect(container.querySelector('[data-map-task="itm_prm_3"] [data-person-mark="claude"]')).toBeTruthy();
    expect(container.querySelector('[data-map-task="itm_prm_5"] [data-person-mark="owner"]')!.getAttribute('title')).toBe(
      'Assigned to You',
    );
    // The list
    fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
    const list = container.querySelector<HTMLElement>('[data-map-list]')!;
    expect(list.querySelector('[data-map-list-task="itm_prm_4"] [data-person-mark="gemini"]')).toBeTruthy();
    expectIconMarks(container.querySelector('[data-map-layer]')!.parentElement!.parentElement!);
    // Task fields and the comment thread in the task panel
    fireEvent.click(card);
    const panel = screen.getByLabelText('Selection details');
    const fields = panel.querySelector<HTMLElement>('[data-task-fields]')!;
    const kinds = [...fields.querySelectorAll<HTMLElement>('[data-person-chip]')].map((chip) => [
      chip.getAttribute('data-person-chip'),
      chip.querySelector('[data-person-mark]')!.getAttribute('data-person-mark'),
      chip.textContent,
    ]);
    expect(kinds).toEqual([
      ['gemini', 'gemini', 'gemini'],
      ['owner', 'owner', 'You'],
      ['Claude', 'claude', 'Claude'],
      ['Alex Rivera', 'person', 'Alex Rivera'],
      ['codex', 'codex', 'codex'],
    ]);
    const authors = [...panel.querySelectorAll<HTMLElement>('[data-comment-author]')].map((m) =>
      m.getAttribute('data-person-mark'),
    );
    expect(authors).toEqual(['claude', 'owner', 'person']);
    // "For any agent" on a comment: the bot
    expect(panel.querySelector('[data-comment-to="all"] [data-person-mark="agent"]')).toBeTruthy();
    expectIconMarks(panel);
    // Tagging a comment via the @ button: each agent shows its own icon in the mention list
    const thread = panel.querySelector<HTMLElement>('[data-comment-thread]')!;
    fireEvent.click(within(thread).getByRole('button', { name: 'Tag an agent or group' }));
    const options = within(thread).getAllByRole('option');
    expect(
      options
        .map((o) => o.querySelector('[data-person-mark]')?.getAttribute('data-person-mark'))
        .filter(Boolean),
    ).toEqual(['agent', 'claude', 'gemini', 'codex', 'person']);
    expectIconMarks(thread);
  });

  it('a picture set in this browser shows in place of the icon; the owner sets theirs from their own mark', async () => {
    const { container } = renderPage();
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-phase="stg_prm_3"]')!);
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-task="itm_prm_5"]')!);
    const panel = screen.getByLabelText('Selection details');
    const own = panel.querySelector<HTMLElement>('[data-own-picture]')!;
    expect(own.getAttribute('title')).toBe('You · choose your picture');
    expect(own.querySelector('[data-person-mark="owner"] svg')).toBeTruthy();
    // The file picker takes an image; a picture is saved small, in this browser only
    expect(panel.querySelector<HTMLInputElement>('[data-own-picture-file]')!.accept).toBe('image/*');
    const picture = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
    act(() => {
      expect(savePicture('owner', picture)).toBe(true);
    });
    expect(JSON.parse(window.localStorage.getItem(PICTURES_KEY)!)).toEqual({ owner: picture });
    const img = container.querySelector<HTMLImageElement>('[data-map-task="itm_prm_5"] [data-person-mark="owner"] img')!;
    expect(img.getAttribute('src')).toBe(picture);
    expect(panel.querySelector('[data-own-picture] img')).toBeTruthy();
    expect(panel.querySelector('[data-own-picture]')!.getAttribute('title')).toBe('You · change your picture');
    // Agents keep their icons; an agent picture saved under its name shows too
    expect(container.querySelector('[data-map-task="itm_prm_4"] [data-person-mark="gemini"] svg')).toBeTruthy();
    act(() => {
      savePicture('Gemini', picture);
    });
    expect(container.querySelector('[data-map-task="itm_prm_4"] [data-person-mark="gemini"] img')).toBeTruthy();
    // Too large, or not an image: not kept
    expect(savePicture('owner', `data:image/png;base64,${'A'.repeat(PICTURE_MAX_BYTES)}`)).toBe(false);
    expect(savePicture('owner', 'javascript:alert(1)')).toBe(false);
    // Removed: the icon again
    fireEvent.click(panel.querySelector<HTMLElement>('[data-own-picture-remove]')!);
    expect(container.querySelector('[data-map-task="itm_prm_5"] [data-person-mark="owner"] svg')).toBeTruthy();
  });
});
