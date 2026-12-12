import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { AttachedFile, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { WorkspaceProvider } from './state/workspace';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 404 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SUMMARIES = [
  'A · Workflow as its own layer (step 8 open)',
  'B · Rows for who acts',
  'C · Diagram cards beside stages',
];

/** An open decision with a report, three attached pictures and one PDF. */
function withPictures(): { data: WorkspaceData; decisionId: string; pictureIds: string[] } {
  const data = structuredClone(INITIAL_WORKSPACE);
  const dec = data.decisions.find((d) => d.status === 'open' && d.documentId)!;
  const base = data.files.find((f) => f.projectId === dec.projectId) ?? data.files[0]!;
  const pictures: AttachedFile[] = SUMMARIES.map((summary, i) => ({
    ...base,
    id: `file_pic_${i}`,
    projectId: dec.projectId,
    name: `${'ABC'[i]}-light.png`,
    fileType: 'image',
    mimeType: 'image/png',
    hasContent: true,
    summary,
  }));
  const pdf: AttachedFile = {
    ...base,
    id: 'file_pdf_notes',
    projectId: dec.projectId,
    name: 'notes.pdf',
    fileType: 'pdf',
    mimeType: 'application/pdf',
    hasContent: true,
    summary: 'Notes',
  };
  // Stored in another order than attached: the panel follows the attached order
  data.files = [...data.files, pdf, ...[...pictures].reverse()];
  dec.sourceFileIds = [...pictures.map((p) => p.id), pdf.id];
  return { data, decisionId: dec.id, pictureIds: pictures.map((p) => p.id) };
}

function renderAt(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="server">
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function panelOf(decisionId: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-decision-details="${decisionId}"]`)!;
}

/** jsdom loads no pictures: give the viewer's hidden picture a natural size. */
function loadViewerPicture(w = 1440, h = 900) {
  const hidden = document.querySelector<HTMLImageElement>('[data-image-viewer] img[aria-hidden="true"]')!;
  Object.defineProperty(hidden, 'naturalWidth', { value: w, configurable: true });
  Object.defineProperty(hidden, 'naturalHeight', { value: h, configurable: true });
  fireEvent.load(hidden);
}

describe('Decision panel: attached pictures lead, large and whole', () => {
  it('Inbox: every picture comes before the background and options, at full width, whole, with its summary as caption', () => {
    const { data, decisionId, pictureIds } = withPictures();
    renderAt(`/inbox?decision=${decisionId}`, data);
    const panel = panelOf(decisionId);
    const section = panel.querySelector<HTMLElement>('[data-details-pictures]')!;
    expect(section).toBeTruthy();
    // One per row, in the order attached
    expect(section.className).toContain('flex-col');
    const buttons = [...section.querySelectorAll<HTMLElement>('[data-details-image]')];
    expect(buttons.map((b) => b.getAttribute('data-details-image'))).toEqual(pictureIds);
    for (const [i, button] of buttons.entries()) {
      // Full width of the panel, the height follows the picture: nothing cut, no fixed box
      expect(button.className).toContain('w-full');
      const img = button.querySelector('img')!;
      expect(img.getAttribute('src')).toBe(`/api/files/${pictureIds[i]}/content`);
      expect(img.className).toContain('w-full');
      expect(img.className).toContain('h-auto');
      expect(img.className).not.toMatch(/\bh-\d|\bh-\[|object-cover|max-h|max-w/);
      expect(img.getAttribute('alt')).toBe(SUMMARIES[i]);
      const caption = button.closest('figure')!.querySelector('figcaption')!;
      expect(caption.querySelector('[data-details-caption]')?.textContent).toBe(SUMMARIES[i]);
    }
    // Pictures first, then the background, then the options
    const background = within(panel).getByRole('region', { name: 'Background' });
    const options = panel.querySelector('[data-answer-options]')!;
    expect(section.compareDocumentPosition(background) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.compareDocumentPosition(options) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The small report frame does not repeat them; a file that is not a picture stays a chip
    expect(panel.querySelector('[data-details-picture]')).toBeNull();
    const chips = within(panel).getByLabelText('Evidence files');
    expect(chips.textContent).toBe('notes.pdf');
    // Each picture still opens its file preview from the caption
    expect(within(panel).getByRole('button', { name: 'Open A-light.png' })).toBeTruthy();
  });

  it('a click opens the viewer at that picture, arrows move through the decision’s pictures, the zoom shows 100 %', () => {
    const { data, decisionId } = withPictures();
    renderAt(`/inbox?decision=${decisionId}`, data);
    const panel = panelOf(decisionId);
    fireEvent.click(within(panel).getByRole('button', { name: `Open picture full screen: ${SUMMARIES[1]}` }));
    let viewer = screen.getByRole('dialog', { name: `Picture: ${SUMMARIES[1]}` });
    expect(viewer.querySelector('[data-viewer-count]')?.textContent).toBe('2 / 3');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: `Picture: ${SUMMARIES[2]}` })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next picture' }));
    expect(screen.getByRole('dialog', { name: `Picture: ${SUMMARIES[0]}` })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    viewer = screen.getByRole('dialog', { name: `Picture: ${SUMMARIES[2]}` });
    expect(viewer.querySelector('[data-viewer-count]')?.textContent).toBe('3 / 3');

    // Fitted first (jsdom's window is 1024 x 768), then the zoom icon shows it at 1440 px
    loadViewerPicture();
    const shown = () => viewer.querySelector<HTMLImageElement>('[data-viewer-image]')!;
    expect(parseFloat(shown().style.width)).toBeLessThan(1440);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Zoom to full size' }));
    expect(shown().style.width).toBe('1440px');
    expect(within(viewer).getByRole('button', { name: 'Fit to window' })).toBeTruthy();

    // Escape closes the viewer only; the panel stays
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('[data-image-viewer]')).toBeNull();
    expect(panelOf(decisionId)).toBeTruthy();
  });

  it('Enter on a picture opens it too (a real button, in the tab order)', () => {
    const { data, decisionId } = withPictures();
    renderAt(`/inbox?decision=${decisionId}`, data);
    const button = within(panelOf(decisionId)).getByRole('button', {
      name: `Open picture full screen: ${SUMMARIES[0]}`,
    });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('tabindex')).toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);
    // Browsers turn Enter on a focused button into a click
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: `Picture: ${SUMMARIES[0]}` })).toBeTruthy();
  });

  it('the report page panel shows the same large pictures', () => {
    const { data, decisionId, pictureIds } = withPictures();
    const dec = data.decisions.find((d) => d.id === decisionId)!;
    renderAt(`/projects/${dec.projectId}/docs/${dec.documentId}?decision=${decisionId}`, data);
    const panel = panelOf(decisionId);
    expect(
      [...panel.querySelectorAll('[data-details-image]')].map((b) => b.getAttribute('data-details-image')),
    ).toEqual(pictureIds);
    expect(panel.querySelectorAll('[data-details-image] img.w-full').length).toBe(3);
  });

  it('the map panel shows the same large pictures', () => {
    const { data, decisionId, pictureIds } = withPictures();
    const dec = data.decisions.find((d) => d.id === decisionId)!;
    renderAt(`/projects/${dec.projectId}?decision=${decisionId}`, data);
    const panel = panelOf(decisionId);
    expect(
      [...panel.querySelectorAll('[data-details-image]')].map((b) => b.getAttribute('data-details-image')),
    ).toEqual(pictureIds);
    expect(panel.querySelectorAll('[data-details-image] img.w-full').length).toBe(3);
  });

  it('a report picture that is an embedded image shows whole at full width, not in a small frame', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.status === 'open' && d.documentId)!;
    dec.sourceFileIds = [];
    const doc = data.documents.find((d) => d.id === dec.documentId)!;
    doc.html = '<html><body><h2>One</h2><img src="data:image/png;base64,AAAA" alt="Mock-up A"></body></html>';
    renderAt(`/inbox?decision=${dec.id}`, data);
    const picture = panelOf(dec.id).querySelector<HTMLElement>('[data-details-picture="image"]')!;
    expect(picture.className).toContain('w-full');
    expect(picture.querySelector('iframe')).toBeNull();
    const img = picture.querySelector('img')!;
    expect(img.className).toContain('w-full');
    expect(img.className).toContain('h-auto');
    fireEvent.click(picture);
    expect(screen.getByRole('dialog', { name: 'Picture: Mock-up A' })).toBeTruthy();
  });

  it('without the file bytes (sample data) the pictures stay file chips and the report picture shows', () => {
    const { data, decisionId } = withPictures();
    render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[`/inbox?decision=${decisionId}`]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/inbox" element={<NeedsYouPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const panel = panelOf(decisionId);
    expect(panel.querySelector('[data-details-pictures]')).toBeNull();
    expect(within(panel).getByLabelText('Evidence files').querySelectorAll('button').length).toBe(4);
  });
});
