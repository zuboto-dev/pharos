import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { AttachedFile, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

const LOCAL_PATH = '/Users/owner/Audits/Batch03-QA-Log.csv';
const REMOTE_PATH = 'ssh://nas.local/scans/batch03.pdf';
const WEB_URL = 'https://example.com/pdf-ua-guide';
const CLOUD_URL = 'https://drive.google.com/file/d/abc123/view';

/** What the screen shows for each location: the full value stays in the tooltip and the copy. */
const SHORT: Record<string, string> = {
  file_rem_audit: '~/Audits/Batch03-QA-Log.csv',
  file_rem_scan: 'nas.local › batch03.pdf',
  file_rem_guide: 'example.com › pdf-ua-guide',
  file_rem_cloud: 'drive.google.com › Client-Tracker',
};
const DEEP_PATH = '/Users/name/Documents/clients/acme/2026/contract-final.pdf';
const LONG_DRIVE_URL =
  'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456/view?usp=sharing';

let writeText: ReturnType<typeof vi.fn>;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/** Accessibility Audit with one source of every location type, all in the "Audits" topic. */
function mappedWorkspace(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const base = data.files.find((f) => f.id === 'file_rem_audit')!;
  const set = (id: string, patch: Partial<AttachedFile>) => {
    const i = data.files.findIndex((f) => f.id === id);
    data.files[i] = { ...data.files[i]!, ...patch };
  };
  set('file_rem_audit', { locationType: 'local', location: LOCAL_PATH, hasContent: false });
  set('file_rem_scan', {
    folder: 'Audits',
    locationType: 'remote',
    location: REMOTE_PATH,
    hasContent: false,
  });
  set('file_rem_guide', {
    folder: 'Audits',
    locationType: 'web',
    location: WEB_URL,
    hasContent: false,
  });
  data.files.push(
    {
      ...base,
      id: 'file_rem_cloud',
      name: 'Client-Tracker.xlsx',
      locationType: 'cloud',
      location: CLOUD_URL,
      hasContent: false,
    },
    {
      ...base,
      id: 'file_rem_proof',
      name: 'Signed-Proof.pdf',
      locationType: 'attached',
      location: undefined,
      hasContent: true,
    },
    // No location and no stored copy: says nothing it cannot back up.
    {
      ...base,
      id: 'file_rem_none',
      name: 'Unmapped-Notes.txt',
      locationType: undefined,
      location: undefined,
      hasContent: false,
    },
    // Marked as attached, but the server holds no readable bytes for it.
    {
      ...base,
      id: 'file_rem_lost',
      name: 'Lost-Copy.pdf',
      locationType: 'attached',
      location: undefined,
      hasContent: false,
    },
    // A bad row that slipped past the server: must never become a link.
    {
      ...base,
      id: 'file_rem_bad',
      name: 'Bad-Link.html',
      locationType: 'web',
      location: 'javascript:alert(1)',
      hasContent: false,
    },
  );
  return data;
}

function renderLibrary(data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="offline">
      <MemoryRouter initialEntries={['/projects/prj_rem/docs']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function renderReader(data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="offline">
      <MemoryRouter initialEntries={['/projects/prj_rem/docs/doc_rem_batch']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** Everything a person can read on screen: text, tooltips, accessible names and placeholders. */
function screenWords(root: Element): string {
  const parts = [root.textContent ?? ''];
  for (const el of root.querySelectorAll('[title],[aria-label],[placeholder]')) {
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(attr);
      if (v) parts.push(v);
    }
  }
  return parts.join('\n');
}

function libraryMain(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>('main') ?? container;
}

function sourceRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-source-row="${id}"]`)!;
}

describe('Library wording: Topic, never Folder', () => {
  it('the fixtures hold no topic named like a folder, so the scan is fair', () => {
    const data = mappedWorkspace();
    for (const name of [
      ...data.documents.map((d) => d.folder),
      ...data.files.map((f) => f.folder),
    ]) {
      expect(name).not.toMatch(/folder/i);
    }
  });

  it('shows no "Folder" on any Library section: all, one topic and sources', () => {
    const { container } = renderLibrary(mappedWorkspace());
    const main = libraryMain(container);
    expect(within(main).getByText('Topics')).toBeTruthy();
    expect(screenWords(main)).not.toMatch(/folder/i);

    fireEvent.click(within(main).getByRole('button', { name: /^Audits/ }));
    expect(screenWords(main)).not.toMatch(/folder/i);

    fireEvent.click(within(main).getByRole('button', { name: /^Sources/ }));
    expect(screenWords(main)).not.toMatch(/folder/i);

    // An empty topic
    fireEvent.change(within(main).getByRole('searchbox'), { target: { value: 'zzz-nothing' } });
    fireEvent.click(within(main).getByRole('button', { name: /^Pinned/ }));
    expect(screenWords(main)).not.toMatch(/folder/i);
    // No way to ask an agent for a report: no button on an empty topic, no requests section
    expect(within(main).getByText('No reports match the search')).toBeTruthy();
    expect(within(main).queryByRole('button', { name: /Request Report/ })).toBeNull();
    expect(within(main).queryByRole('button', { name: /^Report requests/ })).toBeNull();
  });

  it('the four Library views carry no "Folder" either', () => {
    const { container } = renderLibrary(mappedWorkspace());
    const main = libraryMain(container);
    for (const name of ['Compact list', 'Cards', 'Cards with pictures', 'List with pictures']) {
      fireEvent.click(within(main).getByRole('button', { name }));
      expect(screenWords(main)).not.toMatch(/folder/i);
    }
  });

  it('the report page Connected strip shows sources without "Folder" or a duplicate top-bar row', () => {
    const { container } = renderReader(mappedWorkspace());
    const strip = container.querySelector('[data-connected-strip="report"]')!;
    expect(strip).not.toBeNull();
    expect(strip.querySelectorAll('[data-connected-file]').length).toBe(3);
    expect(screen.queryByRole('button', { name: /^Sources \(/ })).toBeNull();
    expect(container.querySelector('[data-sources-row]')).toBeNull();
    expect(screenWords(container)).not.toMatch(/folder/i);
  });
});

describe('Source locations: each type shows its label and the right action', () => {
  function openSources(container: HTMLElement) {
    fireEvent.click(within(libraryMain(container)).getByRole('button', { name: /^Sources/ }));
  }

  it('labels every source with its location type', () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    const expected: Record<string, string> = {
      file_rem_audit: 'Local',
      file_rem_scan: 'Remote',
      file_rem_guide: 'Web',
      file_rem_cloud: 'Cloud',
      file_rem_proof: 'Saved proof',
    };
    for (const [id, label] of Object.entries(expected)) {
      const loc = sourceRow(container, id).querySelector('[data-source-location]')!;
      expect(loc.textContent).toContain(label);
    }
  });

  it('Web and Cloud open with a plain link in a new tab, and copy the link', async () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    for (const [id, url] of [
      ['file_rem_guide', WEB_URL],
      ['file_rem_cloud', CLOUD_URL],
    ] as const) {
      const row = sourceRow(container, id);
      const link = row.querySelector<HTMLAnchorElement>('a')!;
      expect(link.getAttribute('href')).toBe(url);
      expect(link.target).toBe('_blank');
      expect(link.rel).toContain('noopener');
      expect(link.getAttribute('aria-label')).toMatch(/^Open /);
      const shown = row.querySelector<HTMLElement>('[data-source-path]')!;
      expect(shown.textContent).toBe(SHORT[id]);
      expect(shown.getAttribute('title')).toBe(url);
      fireEvent.click(within(row).getByRole('button', { name: /^Copy link to / }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(url));
    }
  });

  it('Local and Remote show the path and copy it: no link, no server fetch', async () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    for (const [id, path] of [
      ['file_rem_audit', LOCAL_PATH],
      ['file_rem_scan', REMOTE_PATH],
    ] as const) {
      const row = sourceRow(container, id);
      expect(row.querySelector('a')).toBeNull();
      const shown = row.querySelector<HTMLElement>('[data-source-path]')!;
      expect(shown.textContent).toBe(SHORT[id]);
      expect(shown.getAttribute('title')).toBe(path);
      expect(within(row).queryByRole('button', { name: /^Open / })).toBeNull();
      const copy = within(row).getByRole('button', { name: /^Copy path of / });
      fireEvent.click(copy);
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(path));
      await waitFor(() => expect(copy.getAttribute('data-copied')).toBe('true'));
    }
    // The path never becomes a link anywhere on the page
    for (const a of container.querySelectorAll('a')) {
      expect(a.getAttribute('href') ?? '').not.toContain('/Users/owner');
      expect(a.getAttribute('href') ?? '').not.toMatch(/^(ssh|file):/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Saved proof previews inline in the file preview', () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    const row = sourceRow(container, 'file_rem_proof');
    expect(row.querySelector('a')).toBeNull();
    expect(within(row).queryByRole('button', { name: /^Copy / })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Preview Signed-Proof.pdf' }));
    expect(screen.getByRole('dialog', { name: 'Source: Signed-Proof.pdf' })).toBeTruthy();
  });

  it('a location that is not http(s) never becomes a link, even when marked Web', () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    const row = sourceRow(container, 'file_rem_bad');
    expect(row.querySelector('a')).toBeNull();
    for (const a of container.querySelectorAll('a')) {
      expect(a.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
  });

  it('an older row with no type is worked out from its location', () => {
    const data = mappedWorkspace();
    const i = data.files.findIndex((f) => f.id === 'file_rem_cloud');
    data.files[i] = { ...data.files[i]!, locationType: undefined };
    const { container } = renderLibrary(data);
    openSources(container);
    const row = sourceRow(container, 'file_rem_cloud');
    expect(row.querySelector('[data-source-location]')!.getAttribute('data-source-location')).toBe(
      'cloud',
    );
    expect(row.querySelector('a')!.getAttribute('href')).toBe(CLOUD_URL);
  });

  it('topic chips and the report Connected strip source preview carry the same label and actions', async () => {
    const lib = renderLibrary(mappedWorkspace());
    fireEvent.click(within(libraryMain(lib.container)).getByRole('button', { name: /^Audits/ }));
    const chip = lib.container.querySelector<HTMLElement>('[data-source-chip="file_rem_guide"]')!;
    expect(chip.textContent).toContain('Web');
    expect(chip.querySelector('a')!.getAttribute('href')).toBe(WEB_URL);
    // A saved copy shows its preview action in the chip too
    const proofChip = lib.container.querySelector<HTMLElement>(
      '[data-source-chip="file_rem_proof"]',
    )!;
    expect(proofChip.textContent).toContain('Saved proof');
    expect(
      within(proofChip).getByRole('button', { name: 'Preview Signed-Proof.pdf' }),
    ).toBeTruthy();
    // A local source chip shows its short path and copies the full path without creating a link
    const localChip = lib.container.querySelector<HTMLElement>(
      '[data-source-chip="file_rem_audit"]',
    )!;
    expect(localChip.textContent).toContain('Local');
    expect(localChip.textContent).toContain(SHORT['file_rem_audit']);
    expect(localChip.textContent).not.toContain(LOCAL_PATH);
    expect(localChip.querySelector('[data-source-path]')!.getAttribute('title')).toBe(LOCAL_PATH);
    expect(localChip.querySelector('a')).toBeNull();
    fireEvent.click(within(localChip).getByRole('button', { name: /^Copy path of / }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(LOCAL_PATH));
    // The name still opens the preview
    fireEvent.click(within(chip).getByRole('button', { name: 'WCAG-SignOff-Checklist.pdf' }));
    expect(screen.getByRole('dialog', { name: 'Source: WCAG-SignOff-Checklist.pdf' })).toBeTruthy();
    lib.unmount();

    const reader = renderReader(mappedWorkspace());
    expect(screen.queryByRole('button', { name: /^Sources \(/ })).toBeNull();
    expect(reader.container.querySelector('[data-sources-row]')).toBeNull();
    const strip = reader.container.querySelector<HTMLElement>('[data-connected-strip="report"]')!;
    fireEvent.click(strip.querySelector<HTMLElement>('[data-connected-file="file_rem_audit"]')!);
    const dialog = screen.getByRole('dialog', { name: 'Source: Batch03-QA-Log.csv' });
    const loc = dialog.querySelector<HTMLElement>('[data-source-location]')!;
    expect(loc.textContent).toContain('Local');
    expect(loc.textContent).toContain(SHORT['file_rem_audit']);
    expect(loc.textContent).not.toContain(LOCAL_PATH);
    expect(loc.querySelector('[data-source-path]')!.getAttribute('title')).toBe(LOCAL_PATH);
    expect(loc.querySelector('a')).toBeNull();
    fireEvent.click(within(loc).getByRole('button', { name: /^Copy path of / }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(LOCAL_PATH));
  });

  it('the file preview shows the same location and actions, with no "Folder"', async () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    fireEvent.click(
      within(sourceRow(container, 'file_rem_audit')).getByRole('button', {
        name: /^Batch03-QA-Log/,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: /^Source: / });
    const loc = dialog.querySelector<HTMLElement>('[data-source-location]')!;
    expect(loc.getAttribute('data-source-location')).toBe('local');
    expect(loc.textContent).toContain('Local');
    expect(loc.textContent).toContain(SHORT['file_rem_audit']);
    expect(loc.textContent).not.toContain(LOCAL_PATH);
    expect(loc.querySelector('[data-source-path]')!.getAttribute('title')).toBe(LOCAL_PATH);
    expect(loc.querySelector('a')).toBeNull();
    expect(within(loc).queryByRole('button', { name: /^Preview / })).toBeNull();
    fireEvent.click(within(loc).getByRole('button', { name: /^Copy path of / }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(LOCAL_PATH));
    expect(screenWords(dialog)).not.toMatch(/folder/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a source with no location and no stored copy shows a quiet dash, never "Saved proof"', () => {
    const { container } = renderLibrary(mappedWorkspace());
    openSources(container);
    for (const id of ['file_rem_none', 'file_rem_lost']) {
      const row = sourceRow(container, id);
      const loc = row.querySelector<HTMLElement>('[data-source-location]')!;
      expect(loc.getAttribute('data-source-location')).toBe('none');
      expect(loc.getAttribute('title')).toBe('No location recorded');
      expect(loc.textContent).toBe('—');
      expect(row.textContent).not.toContain('Saved proof');
      expect(loc.querySelector('a, button')).toBeNull();
      expect(within(row).queryByRole('button', { name: /^(Preview|Copy|Open) / })).toBeNull();
    }
    // The real stored copy still says Saved proof
    expect(sourceRow(container, 'file_rem_proof').textContent).toContain('Saved proof');
    // Same in the preview and in a topic chip
    fireEvent.click(
      within(sourceRow(container, 'file_rem_none')).getByRole('button', {
        name: /^Unmapped-Notes/,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Source: Unmapped-Notes.txt' });
    expect(dialog.textContent).not.toContain('Saved proof');
    expect(
      dialog.querySelector('[data-source-location]')!.getAttribute('data-source-location'),
    ).toBe('none');
  });
});

describe('Source locations show a short form; the full value stays in the tooltip and the copy', () => {
  /** The owner's two examples added to the sample sources, so long values are really there. */
  function longWorkspace(): WorkspaceData {
    const data = mappedWorkspace();
    const base = data.files.find((f) => f.id === 'file_rem_audit')!;
    data.files.push(
      {
        ...base,
        id: 'file_rem_deep',
        name: 'contract-final.pdf',
        locationType: 'local',
        location: DEEP_PATH,
        hasContent: false,
      },
      {
        ...base,
        id: 'file_rem_drive',
        name: 'contract-final.pdf',
        locationType: 'cloud',
        location: LONG_DRIVE_URL,
        hasContent: false,
      },
    );
    return data;
  }

  const EXPECTED: Record<string, string> = {
    ...SHORT,
    file_rem_deep: '…/2026/contract-final.pdf',
    file_rem_drive: 'drive.google.com › contract-final',
  };

  it('no visible text on the Sources view is longer than the short form', async () => {
    const data = longWorkspace();
    const { container } = renderLibrary(data);
    fireEvent.click(within(libraryMain(container)).getByRole('button', { name: /^Sources/ }));
    const located = data.files.filter(
      (f) => f.projectId === 'prj_rem' && f.location && /^(http|\/|ssh)/.test(f.location),
    );
    expect(located.length).toBeGreaterThanOrEqual(6);
    for (const file of located) {
      const row = sourceRow(container, file.id);
      const full = file.location!;
      const shown = row.querySelector<HTMLElement>('[data-source-path]')!;
      if (EXPECTED[file.id]) expect(shown.textContent).toBe(EXPECTED[file.id]);
      expect(shown.textContent!.length).toBeLessThan(full.length);
      // The full value is only in the tooltip, never in the visible text
      expect(row.textContent).not.toContain(full);
      expect(shown.getAttribute('title')).toBe(full);
      // One line, cut with an ellipsis, never word-wrapped
      expect(shown.className).toMatch(/\btruncate\b/);
      expect(shown.className).toMatch(/\bwhitespace-nowrap\b/);
    }
    // Nothing visible is longer than the longest short form of the sample sources
    const longestShort = Math.max(...Object.values(EXPECTED).map((v) => v.length));
    for (const el of libraryMain(container).querySelectorAll('[data-source-path]')) {
      expect(el.textContent!.length).toBeLessThanOrEqual(longestShort);
    }
    // The copy button still copies the full value; the open link is the full address
    const deep = sourceRow(container, 'file_rem_deep');
    fireEvent.click(within(deep).getByRole('button', { name: /^Copy path of / }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(DEEP_PATH));
    const drive = sourceRow(container, 'file_rem_drive');
    expect(drive.querySelector('a')!.getAttribute('href')).toBe(LONG_DRIVE_URL);
    fireEvent.click(within(drive).getByRole('button', { name: /^Copy link to / }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(LONG_DRIVE_URL));
  });

  it('the file panel shows the short form, with the full value in the tooltip and the copy', async () => {
    const { container } = renderLibrary(longWorkspace());
    fireEvent.click(within(libraryMain(container)).getByRole('button', { name: /^Sources/ }));
    fireEvent.click(
      within(sourceRow(container, 'file_rem_deep')).getByRole('button', {
        name: /^contract-final/,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: /^Source: / });
    const loc = dialog.querySelector<HTMLElement>('[data-source-location]')!;
    const shown = loc.querySelector<HTMLElement>('[data-source-path]')!;
    expect(shown.textContent).toBe('…/2026/contract-final.pdf');
    expect(shown.getAttribute('title')).toBe(DEEP_PATH);
    expect(dialog.textContent).not.toContain(DEEP_PATH);
    fireEvent.click(within(loc).getByRole('button', { name: /^Copy path of / }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(DEEP_PATH));
  });

  it('saved proof stays as it is: its label and preview, no path and no copy', () => {
    const { container } = renderLibrary(longWorkspace());
    fireEvent.click(within(libraryMain(container)).getByRole('button', { name: /^Sources/ }));
    const row = sourceRow(container, 'file_rem_proof');
    const loc = row.querySelector<HTMLElement>('[data-source-location]')!;
    expect(loc.getAttribute('data-source-location')).toBe('attached');
    expect(loc.textContent).toBe('Saved proof');
    expect(loc.querySelector('[data-source-path]')).toBeNull();
    expect(within(row).getByRole('button', { name: 'Preview Signed-Proof.pdf' })).toBeTruthy();
  });
});
