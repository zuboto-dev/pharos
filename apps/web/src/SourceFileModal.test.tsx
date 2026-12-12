import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { AttachedFile, WorkspaceData } from '@pharos/schema';
import { DecisionDetailsDrawer } from './components/DecisionDetails';
import { FilePreviewContent, FilePreviewDrawer } from './components/FilePreviewDrawer';
import { INITIAL_WORKSPACE } from './data/fixtures';
import {
  classifySourceFile,
  MAX_TEXT_PREVIEW_BYTES,
  parseDelimited,
  parseMarkdown,
  readTextCapped,
  safeHref,
} from './lib/sourceFileViewer';
import { useWorkspace, WorkspaceProvider } from './state/workspace';

/* ------------------------------------------------------------------------------------------------
 * Set-up: fetch answers by address; every other address gets a 404
 * ---------------------------------------------------------------------------------------------- */

type Answer = (init?: RequestInit) => Response | Promise<Response> | Record<string, unknown>;
let answers: Record<string, Answer> = {};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  answers = {};
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const answer = answers[url];
    if (answer) return answer(init);
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.style.overflow = '';
});

const BASE = INITIAL_WORKSPACE.files[0]!;
const contentUrl = (id: string) => `/api/files/${id}/content`;

function makeFile(over: Partial<AttachedFile> & { id: string; name: string }): AttachedFile {
  return {
    ...BASE,
    fileType: 'document',
    mimeType: undefined,
    hasContent: true,
    sizeLabel: '4 KB',
    summary: `Summary of ${over.name}`,
    locationType: undefined,
    location: undefined,
    ...over,
  } as AttachedFile;
}

function dataWith(file: AttachedFile): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  data.files = [...data.files.filter((f) => f.id !== file.id), file];
  return data;
}

function renderPreview(file: AttachedFile) {
  return render(
    <WorkspaceProvider initialData={dataWith(file)} initialConnectionMode="server">
      <MemoryRouter>
        <FilePreviewContent file={file} />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function OpenOnMount({ id }: { id: string }) {
  const { openFilePreview } = useWorkspace();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    openFilePreview(id);
  }, [id, openFilePreview]);
  return null;
}

function renderDrawer(file: AttachedFile) {
  return render(
    <WorkspaceProvider initialData={dataWith(file)} initialConnectionMode="server">
      <MemoryRouter>
        <OpenOnMount id={file.id} />
        <FilePreviewDrawer />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const modal = () => document.querySelector<HTMLElement>('[data-source-file-modal]');

function openViewer(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
  const m = modal();
  expect(m).toBeTruthy();
  return m!;
}

function textAnswer(text: string, type = 'text/plain'): Answer {
  return () => new Response(text, { status: 200, headers: { 'content-type': type } });
}

/* ------------------------------------------------------------------------------------------------
 * Opening
 * ---------------------------------------------------------------------------------------------- */

describe('Source file viewer: opening from a file preview', () => {
  it('"Open file" opens the in-app viewer, and no link opens the stored file in a new tab', () => {
    const file = makeFile({ id: 'file_notes', name: 'notes.txt', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = textAnswer('hello');
    renderPreview(file);

    const tabLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')).filter(
      (a) => a.getAttribute('href')?.includes('/api/files/'),
    );
    expect(tabLinks).toHaveLength(0);
    expect(modal()).toBeNull();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();

    const m = openViewer();
    expect(m.getAttribute('role')).toBe('dialog');
    expect(m.getAttribute('aria-modal')).toBe('true');
    expect(m.getAttribute('data-source-file-modal')).toBe(file.id);
    expect(screen.getByRole('dialog', { name: 'notes.txt' })).toBe(m);
    // Rendered over the page, outside the preview
    expect(m.closest('[data-file-preview]')).toBeNull();
  });

  it('a click on the picture thumbnail opens the same viewer', () => {
    const file = makeFile({ id: 'file_pic', name: 'chart.png', fileType: 'image', mimeType: 'image/png' });
    renderPreview(file);
    const thumb = screen.getByRole('button', { name: 'Open chart.png in the viewer' });
    expect(thumb.getAttribute('title')).toBe('Open chart.png in the viewer');
    fireEvent.click(thumb);
    expect(modal()?.getAttribute('data-source-kind')).toBe('image');
  });

  it('a pointer-only file keeps its outside link and copy button, without an "Open file" viewer', () => {
    const web = makeFile({
      id: 'file_web',
      name: 'Spec',
      hasContent: false,
      locationType: 'web',
      location: 'https://example.com/spec',
    });
    renderPreview(web);
    expect(screen.queryByRole('button', { name: 'Open file' })).toBeNull();
    const link = screen.getByRole('link', { name: 'Open Spec' }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://example.com/spec');
    expect(link.target).toBe('_blank');
    expect(screen.getByRole('button', { name: 'Copy link to Spec' })).toBeTruthy();
    cleanup();

    const local = makeFile({
      id: 'file_local',
      name: 'plan.xlsx',
      hasContent: false,
      locationType: 'local',
      location: '/Users/someone/plan.xlsx',
    });
    renderPreview(local);
    expect(screen.queryByRole('button', { name: 'Open file' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy path of plan.xlsx' })).toBeTruthy();
  });
});

/* ------------------------------------------------------------------------------------------------
 * Pictures and PDFs
 * ---------------------------------------------------------------------------------------------- */

describe('Source file viewer: pictures', () => {
  it('shows the picture, switches Fit / 100 % by button, keys and a click, and offers a download', () => {
    const file = makeFile({ id: 'file_img', name: 'shot.png', fileType: 'image', mimeType: 'image/png' });
    renderPreview(file);
    const m = openViewer();
    const img = within(m).getByRole('img');
    expect(img.getAttribute('src')).toBe(contentUrl(file.id));
    Object.defineProperty(img, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 600, configurable: true });
    fireEvent.load(img);

    expect(img.getAttribute('data-zoom')).toBe('fit');
    fireEvent.click(within(m).getByRole('button', { name: 'Show at full size (1)' }));
    expect(img.getAttribute('data-zoom')).toBe('1');
    expect(img.style.width).toBe('800px');
    expect(within(m).getByRole('button', { name: 'Fit to window (0)' }).textContent).toBe('100%');

    fireEvent.keyDown(m, { key: '+' });
    expect(img.getAttribute('data-zoom')).toBe('1.25');
    fireEvent.keyDown(m, { key: '-' });
    expect(img.getAttribute('data-zoom')).toBe('1');
    fireEvent.keyDown(m, { key: '0' });
    expect(img.getAttribute('data-zoom')).toBe('fit');
    fireEvent.keyDown(m, { key: '1' });
    expect(img.getAttribute('data-zoom')).toBe('1');
    fireEvent.click(img);
    expect(img.getAttribute('data-zoom')).toBe('fit');

    const download = within(m).getByRole('link', { name: /Download/ }) as HTMLAnchorElement;
    expect(download.getAttribute('href')).toBe(contentUrl(file.id));
    expect(download.getAttribute('download')).toBe('shot.png');
    expect(download.getAttribute('target')).toBeNull();
    for (const b of within(m).getAllByRole('button')) {
      if (!b.textContent?.trim()) {
        expect(b.getAttribute('aria-label')).toBeTruthy();
        expect(b.getAttribute('title')).toBeTruthy();
      }
    }
  });

  it('a picture already loaded from the cache is ready at once; zoom stops at its limits', () => {
    const file = makeFile({ id: 'file_cached', name: 'cached.png', fileType: 'image', mimeType: 'image/png' });
    const complete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
    const nw = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth');
    const nh = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalHeight');
    Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { configurable: true, get: () => 400 });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', { configurable: true, get: () => 300 });
    try {
      renderPreview(file);
      const m = openViewer();
      // No load event fired: the loading bar is already off and the size is known
      expect(m.querySelector('[role="progressbar"]')).toBeNull();
      fireEvent.click(within(m).getByRole('button', { name: 'Show at full size (1)' }));
      const img = within(m).getByRole('img');
      expect(img.style.width).toBe('400px');

      const zoomIn = within(m).getByRole('button', { name: 'Zoom in (+)' }) as HTMLButtonElement;
      const zoomOut = within(m).getByRole('button', { name: 'Zoom out (−)' }) as HTMLButtonElement;
      for (let i = 0; i < 9; i += 1) fireEvent.keyDown(m, { key: '+' });
      expect(zoomIn.disabled).toBe(false);
      // The last step by button: it disables, and the focus stays in the window
      zoomIn.focus();
      // Browsers drop the focus off a button that becomes disabled; the test DOM does not
      zoomIn.addEventListener('click', () => zoomIn.blur(), { once: true });
      fireEvent.click(zoomIn);
      expect(img.getAttribute('data-zoom')).toBe('8');
      expect(zoomIn.disabled).toBe(true);
      expect(m.contains(document.activeElement)).toBe(true);
      expect(zoomOut.disabled).toBe(false);
      for (let i = 0; i < 40; i += 1) fireEvent.keyDown(m, { key: '-' });
      expect(img.getAttribute('data-zoom')).toBe('0.1');
      expect(zoomOut.disabled).toBe(true);
      expect(zoomIn.disabled).toBe(false);
    } finally {
      for (const [k, d] of [['complete', complete], ['naturalWidth', nw], ['naturalHeight', nh]] as const) {
        if (d) Object.defineProperty(HTMLImageElement.prototype, k, d);
        else delete (HTMLImageElement.prototype as unknown as Record<string, unknown>)[k];
      }
    }
  });

  it('a picture that fails to load shows the download card', () => {
    const file = makeFile({ id: 'file_bad', name: 'broken.png', fileType: 'image', mimeType: 'image/png' });
    renderPreview(file);
    const m = openViewer();
    fireEvent.error(within(m).getByRole('img'));
    expect(within(m).getByText('This picture could not be shown')).toBeTruthy();
    expect(within(m).getAllByRole('link', { name: /Download/ }).length).toBeGreaterThan(0);
    // The zoom keys do nothing on the error card
    const keyEvent = new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true });
    m.dispatchEvent(keyEvent);
    expect(keyEvent.defaultPrevented).toBe(false);
    expect(within(m).queryByRole('group', { name: 'Zoom' })).toBeNull();
  });
});

describe('Source file viewer: PDFs', () => {
  it('embeds the PDF in a frame inside the window, with a download link', () => {
    const file = makeFile({ id: 'file_pdf', name: 'brief.pdf', fileType: 'pdf', mimeType: 'application/pdf' });
    renderPreview(file);
    const m = openViewer();
    const frame = m.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe(contentUrl(file.id));
    expect(frame.getAttribute('title')).toBe('brief.pdf');
    expect(within(m).getByRole('link', { name: /Download/ }).getAttribute('download')).toBe('brief.pdf');
    // No fetch of the bytes: the frame loads them itself
    expect(fetchMock.mock.calls.some(([u]) => u === contentUrl(file.id))).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------------
 * Text kinds
 * ---------------------------------------------------------------------------------------------- */

describe('Source file viewer: JSON, CSV, Markdown, HTML', () => {
  it('JSON: pretty-printed with two spaces, Raw shows it as written', async () => {
    const file = makeFile({ id: 'file_json', name: 'data.json', mimeType: 'application/json' });
    answers[contentUrl(file.id)] = textAnswer('{"a":1,"b":[true]}', 'application/json');
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-source-text]')).toBeTruthy());
    expect(m.querySelector('[data-source-text]')!.textContent).toBe('{\n  "a": 1,\n  "b": [\n    true\n  ]\n}');
    fireEvent.click(within(m).getByRole('button', { name: 'Raw' }));
    expect(m.querySelector('[data-source-text]')!.textContent).toBe('{"a":1,"b":[true]}');
    fireEvent.click(within(m).getByRole('button', { name: 'Formatted' }));
    expect(m.querySelector('[data-source-text]')!.textContent).toContain('  "a": 1');
  });

  it('JSON that does not parse is shown as written, with a note', async () => {
    const file = makeFile({ id: 'file_badjson', name: 'broken.json', mimeType: 'application/json' });
    answers[contentUrl(file.id)] = textAnswer('{"a":', 'application/json');
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-json-invalid]')).toBeTruthy());
    expect(m.querySelector('[data-source-text]')!.textContent).toBe('{"a":');
  });

  it('CSV: quoted fields, doubled quotes, commas and line breaks inside quotes become a table; Raw shows the text', async () => {
    const csv = 'name,note,amount\r\n"Smith, Jo","said ""hi""",12\r\nLee,"two\nlines",7\r\n';
    const file = makeFile({ id: 'file_csv', name: 'rows.csv', mimeType: 'text/csv', fileType: 'spreadsheet' });
    answers[contentUrl(file.id)] = textAnswer(csv, 'text/csv');
    renderPreview(file);
    const m = openViewer();
    const table = await waitFor(() => {
      const t = m.querySelector('table');
      expect(t).toBeTruthy();
      return t!;
    });
    expect(Array.from(table.querySelectorAll('th')).map((th) => th.textContent)).toEqual(['name', 'note', 'amount']);
    const cells = Array.from(table.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent),
    );
    expect(cells).toEqual([
      ['Smith, Jo', 'said "hi"', '12'],
      ['Lee', 'two\nlines', '7'],
    ]);
    fireEvent.click(within(m).getByRole('button', { name: 'Raw' }));
    expect(m.querySelector('table')).toBeNull();
    expect(m.querySelector('[data-source-text]')!.textContent).toBe(csv);
    fireEvent.click(within(m).getByRole('button', { name: 'Table' }));
    expect(m.querySelector('table')).toBeTruthy();
  });

  it('CSV over 500 rows shows the first 500 and says how many there are', async () => {
    const csv = ['n', ...Array.from({ length: 620 }, (_, i) => String(i))].join('\n');
    const file = makeFile({ id: 'file_big_csv', name: 'many.csv', mimeType: 'text/csv' });
    answers[contentUrl(file.id)] = textAnswer(csv, 'text/csv');
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-table-cap]')).toBeTruthy());
    expect(m.querySelectorAll('tbody tr')).toHaveLength(500);
    expect(m.querySelector('[data-table-cap]')!.textContent).toBe('Showing first 500 of 620 rows');
  });

  it('Markdown: headings, lists, code, emphasis and safe links render; javascript: links and raw HTML stay text', async () => {
    const md = [
      '# Title',
      '## Part two',
      '',
      'Some **bold** and *soft* words with `code`.',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '> quoted',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '---',
      '',
      '[safe](https://example.com) [evil](javascript:alert(1)) [data](data:text/html,hi) [mail](mailto:a@example.com)',
      '',
      '<script>alert("x")</script> <img src=x onerror=alert(1)>',
    ].join('\n');
    const file = makeFile({ id: 'file_md', name: 'README.md', mimeType: 'text/markdown' });
    answers[contentUrl(file.id)] = textAnswer(md, 'text/markdown');
    renderPreview(file);
    const m = openViewer();
    const article = await waitFor(() => {
      const a = m.querySelector('[data-source-markdown]');
      expect(a).toBeTruthy();
      return a as HTMLElement;
    });
    expect(article.querySelector('h1')!.textContent).toBe('Title');
    expect(article.querySelector('h2')!.textContent).toBe('Part two');
    expect(article.querySelector('strong')!.textContent).toBe('bold');
    expect(article.querySelector('em')!.textContent).toBe('soft');
    expect(article.querySelector('p code')!.textContent).toBe('code');
    expect(Array.from(article.querySelectorAll('ul li')).map((li) => li.textContent)).toEqual(['one', 'two']);
    expect(Array.from(article.querySelectorAll('ol li')).map((li) => li.textContent)).toEqual(['first', 'second']);
    expect(article.querySelector('blockquote')!.textContent).toBe('quoted');
    expect(article.querySelector('pre code')!.textContent).toBe('const x = 1;');
    expect(article.querySelector('hr')).toBeTruthy();

    const links = Array.from(article.querySelectorAll('a')).map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toEqual([
      ['safe', 'https://example.com'],
      ['mail', 'mailto:a@example.com'],
    ]);
    expect(article.textContent).toContain('evil');
    expect(article.querySelector('a[href^="javascript"], a[href^="data"]')).toBeNull();
    expect(document.querySelector('[data-source-file-modal] script')).toBeNull();
    expect(article.querySelector('img')).toBeNull();
    expect(article.textContent).toContain('<script>alert("x")</script>');

    fireEvent.click(within(m).getByRole('button', { name: 'Raw' }));
    expect(m.querySelector('[data-source-text]')!.textContent).toBe(md);
  });

  it('HTML source is shown as text in a monospace block, never in a frame or as page markup', async () => {
    const html = '<!doctype html><h1 id="inj">Hi</h1><script>window.__hit = 1</script>';
    const file = makeFile({ id: 'file_html', name: 'page.html', mimeType: 'text/html' });
    answers[contentUrl(file.id)] = textAnswer(html, 'text/html');
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-source-text]')).toBeTruthy());
    const pre = m.querySelector('[data-source-text]')!;
    expect(pre.tagName).toBe('PRE');
    expect(pre.className).toContain('font-mono');
    expect(pre.textContent).toBe(html);
    expect(m.querySelector('iframe')).toBeNull();
    expect(document.getElementById('inj')).toBeNull();
    expect(m.querySelector('script')).toBeNull();
    expect(m.getAttribute('data-source-kind')).toBe('html');
  });

  it('plain text shows its line count, and the wrap switch changes wrapping', async () => {
    const file = makeFile({ id: 'file_log', name: 'run.log' });
    answers[contentUrl(file.id)] = textAnswer('a\nb\nc\n');
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-line-count]')).toBeTruthy());
    expect(m.querySelector('[data-line-count]')!.textContent).toBe('3 lines');
    const pre = m.querySelector('[data-source-text]')!;
    expect(pre.className).toContain('whitespace-pre-wrap');
    fireEvent.click(within(m).getByRole('button', { name: 'Stop wrapping lines' }));
    expect(m.querySelector('[data-source-text]')!.className).not.toContain('whitespace-pre-wrap');
  });
});

/* ------------------------------------------------------------------------------------------------
 * Size cap, errors, abort, unsupported
 * ---------------------------------------------------------------------------------------------- */

describe('Source file viewer: size cap, errors and clean-up', () => {
  it('a Content-Length over the cap shows the size notice without reading the body', async () => {
    const getReader = vi.fn();
    const text = vi.fn(async () => 'never');
    const file = makeFile({ id: 'file_huge', name: 'huge.log', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(3 * 1024 * 1024) }),
        body: { getReader },
        text,
      }) as unknown as Response;
    renderPreview(file);
    const m = openViewer();
    await waitFor(() =>
      expect(within(m).getByText('File is too large for inline text preview (3.0 MB)')).toBeTruthy(),
    );
    expect(getReader).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
    expect(within(m).getAllByRole('link', { name: /Download/ }).length).toBeGreaterThan(0);
  });

  it('an oversized body without Content-Length is cut at the cap with a notice', async () => {
    const big = 'x'.repeat(MAX_TEXT_PREVIEW_BYTES + 5000);
    const file = makeFile({ id: 'file_long', name: 'long.txt', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = () => new Response(big, { status: 200 });
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-source-truncated]')).toBeTruthy());
    expect(m.querySelector('[data-source-truncated]')!.textContent).toBe(
      'Showing first 512 KB — download to inspect the full file',
    );
    expect(m.querySelector('[data-source-text]')!.textContent!.length).toBe(MAX_TEXT_PREVIEW_BYTES);
  });

  it('readTextCapped stops reading a stream at the cap and cancels it', async () => {
    const cancel = vi.fn(async () => undefined);
    const chunks = [new Uint8Array(6).fill(97), new Uint8Array(6).fill(98), new Uint8Array(6).fill(99)];
    const read = vi.fn(async () => {
      const value = chunks.shift();
      return value ? { done: false, value } : { done: true, value: undefined };
    });
    const res = { body: { getReader: () => ({ read, cancel }) }, text: vi.fn() };
    const out = await readTextCapped(res as never, 10);
    expect(out).toEqual({ text: 'aaaaaabbbb', truncated: true });
    expect(cancel).toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
    expect(res.text).not.toHaveBeenCalled();
  });

  it('readTextCapped: a stream that ends exactly at the cap is whole; one byte more is cut', async () => {
    const stream = (sizes: number[]) => {
      const fills = [97, 98, 99];
      const chunks = sizes.map((n, i) => new Uint8Array(n).fill(fills[i]!));
      const cancel = vi.fn(async () => undefined);
      const read = vi.fn(async () => {
        const value = chunks.shift();
        return value ? { done: false, value } : { done: true, value: undefined };
      });
      return { res: { body: { getReader: () => ({ read, cancel }) }, text: vi.fn() }, cancel };
    };
    const exact = stream([6, 4]);
    expect(await readTextCapped(exact.res as never, 10)).toEqual({ text: 'aaaaaabbbb', truncated: false });
    expect(exact.cancel).not.toHaveBeenCalled();

    const over = stream([6, 4, 1]);
    expect(await readTextCapped(over.res as never, 10)).toEqual({ text: 'aaaaaabbbb', truncated: true });
    expect(over.cancel).toHaveBeenCalled();
  });

  it('while text loads, the viewer shows no words, only a status for screen readers', async () => {
    const file = makeFile({ id: 'file_slow', name: 'slow.txt', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = () => new Promise<Response>(() => undefined);
    renderPreview(file);
    const m = openViewer();
    const status = within(m).getByRole('status');
    expect(status.textContent).toBe('Loading file…');
    expect(status.className).toContain('sr-only');
  });

  it('a failed fetch shows the error with Retry, and Retry loads it again', async () => {
    const file = makeFile({ id: 'file_err', name: 'err.txt', mimeType: 'text/plain' });
    let calls = 0;
    answers[contentUrl(file.id)] = () => {
      calls += 1;
      return calls === 1 ? new Response('no', { status: 500 }) : new Response('second try', { status: 200 });
    };
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(within(m).getByText('This file could not be loaded')).toBeTruthy());
    expect(within(m).getByText('The server answered 500')).toBeTruthy();
    expect(within(m).getAllByRole('link', { name: /Download/ }).length).toBeGreaterThan(0);
    fireEvent.click(within(m).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(m.querySelector('[data-source-text]')?.textContent).toBe('second try'));
  });

  it('closing the viewer aborts a fetch still in flight', async () => {
    const file = makeFile({ id: 'file_slow', name: 'slow.txt', mimeType: 'text/plain' });
    let signal: AbortSignal | undefined;
    answers[contentUrl(file.id)] = (init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    };
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(signal).toBeTruthy());
    expect(signal!.aborted).toBe(false);
    fireEvent.click(within(m).getByRole('button', { name: 'Close' }));
    expect(modal()).toBeNull();
    expect(signal!.aborted).toBe(true);
  });

  it('an unsupported file shows the card with name, type, size and download, and fetches nothing', () => {
    const file = makeFile({
      id: 'file_zip',
      name: 'bundle.zip',
      mimeType: 'application/zip',
      sizeLabel: '2.1 MB',
    });
    renderPreview(file);
    const m = openViewer();
    expect(within(m).getByText("Inline preview isn't available for this file type")).toBeTruthy();
    const card = m.querySelector('[data-source-notice]') as HTMLElement;
    expect(within(card).getByText('bundle.zip')).toBeTruthy();
    expect(within(card).getByText('application/zip')).toBeTruthy();
    expect(within(card).getByText('2.1 MB')).toBeTruthy();
    expect(within(card).getByRole('link', { name: /Download/ }).getAttribute('download')).toBe('bundle.zip');
    expect(fetchMock.mock.calls.some(([u]) => u === contentUrl(file.id))).toBe(false);
  });

  it('text with NUL bytes falls back to the card instead of garbled characters', async () => {
    const file = makeFile({ id: 'file_nul', name: 'odd.txt', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = textAnswer('PK\u0000\u0003garbage');
    renderPreview(file);
    const m = openViewer();
    await waitFor(() => expect(m.querySelector('[data-source-notice]')).toBeTruthy());
    expect(m.querySelector('[data-source-text]')).toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------------
 * Window behaviour
 * ---------------------------------------------------------------------------------------------- */

describe('Source file viewer: window behaviour', () => {
  it('Escape closes only the viewer; the drawer under it stays until the next Escape', async () => {
    const file = makeFile({ id: 'file_drawer', name: 'drawer.txt', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = textAnswer('body');
    renderDrawer(file);
    await waitFor(() => expect(document.querySelector('[data-file-preview-drawer]')).toBeTruthy());
    const m = openViewer();
    fireEvent.keyDown(m, { key: 'Escape' });
    expect(modal()).toBeNull();
    expect(document.querySelector('[data-file-preview-drawer]')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('[data-file-preview-drawer]')).toBeNull());
  });

  it('Escape over a decision drawer, a file drawer and the viewer closes one layer at a time', async () => {
    const file = makeFile({ id: 'file_layers', name: 'layers.txt', mimeType: 'text/plain' });
    answers[contentUrl(file.id)] = textAnswer('body');
    const data = dataWith(file);
    const decision = data.decisions.find((d) => d.status === 'open')!;
    function Layers() {
      const [open, setOpen] = useState(true);
      return (
        <>
          {open && <DecisionDetailsDrawer decision={decision} onClose={() => setOpen(false)} />}
          <OpenOnMount id={file.id} />
          <FilePreviewDrawer />
        </>
      );
    }
    render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter>
          <Layers />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const decisionDrawer = () => document.querySelector(`[data-decision-details="${decision.id}"]`);
    const fileDrawer = () => document.querySelector('[data-file-preview-drawer]');
    await waitFor(() => expect(fileDrawer()).toBeTruthy());
    expect(decisionDrawer()).toBeTruthy();
    const m = openViewer();

    fireEvent.keyDown(m, { key: 'Escape' });
    expect(modal()).toBeNull();
    expect(fileDrawer()).toBeTruthy();
    expect(decisionDrawer()).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(fileDrawer()).toBeNull());
    expect(decisionDrawer()).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(decisionDrawer()).toBeNull());
  });

  it('a click on the backdrop closes the viewer, a click inside does not', () => {
    const file = makeFile({ id: 'file_bd', name: 'bd.zip', mimeType: 'application/zip' });
    renderPreview(file);
    const m = openViewer();
    fireEvent.mouseDown(m);
    fireEvent.click(m);
    expect(modal()).toBeTruthy();
    const backdrop = document.querySelector('[data-source-file-backdrop]')!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(modal()).toBeNull();
  });

  it('focus moves into the viewer, returns to "Open file" on close, and the page scroll is locked meanwhile', () => {
    const file = makeFile({ id: 'file_focus', name: 'f.zip', mimeType: 'application/zip' });
    renderPreview(file);
    document.body.style.overflow = 'auto';
    const trigger = screen.getByRole('button', { name: 'Open file' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    const m = openViewer();
    expect(m.contains(document.activeElement)).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    expect(within(m).getByRole('button', { name: 'Close' }).getAttribute('title')).toBe('Close (Esc)');
    act(() => {
      fireEvent.click(within(m).getByRole('button', { name: 'Close' }));
    });
    expect(modal()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe('auto');
  });
});

/* ------------------------------------------------------------------------------------------------
 * Pure helpers
 * ---------------------------------------------------------------------------------------------- */

describe('Source file viewer helpers', () => {
  it('classifies by MIME type, then name, then file type', () => {
    const c = (name: string, mimeType?: string, fileType: AttachedFile['fileType'] = 'document') =>
      classifySourceFile({ name, mimeType, fileType });
    expect(c('a.png', 'image/png')).toBe('image');
    expect(c('a', undefined, 'image')).toBe('image');
    expect(c('a.pdf', 'application/octet-stream')).toBe('pdf');
    expect(c('a.pdf')).toBe('pdf');
    expect(c('a.json', 'application/json; charset=utf-8')).toBe('json');
    expect(c('README.md', 'text/plain')).toBe('markdown');
    expect(c('x.tsv')).toBe('tsv');
    expect(c('x.html', 'text/html')).toBe('html');
    expect(c('.env')).toBe('code');
    expect(c('a.yaml', 'application/x-yaml')).toBe('code');
    expect(c('notes.pdf', 'text/plain')).toBe('text');
    expect(c('pic.png', 'text/plain')).toBe('text');
    expect(c('feed', 'application/rss+xml')).toBe('code');
    expect(c('logo.svg', 'image/svg+xml')).toBe('image');
    expect(c('app.js', 'application/x-javascript')).toBe('code');
    expect(c('run', 'application/x-sh')).toBe('code');
    expect(c('a.xlsx', undefined, 'spreadsheet')).toBe('unsupported');
    expect(c('a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(
      'unsupported',
    );
  });

  it('parses CSV and TSV per RFC 4180', () => {
    expect(parseDelimited('a,b\r\n"x, y","q""q"\n"multi\r\nline",z')).toEqual([
      ['a', 'b'],
      ['x, y', 'q"q'],
      ['multi\r\nline', 'z'],
    ]);
    expect(parseDelimited('a\tb\n1\t2', '\t')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseDelimited('a,,\n')).toEqual([['a', '', '']]);
  });

  it('allows only http(s) and mailto links', () => {
    expect(safeHref('https://x.test')).toBe('https://x.test');
    expect(safeHref('mailto:a@x.test')).toBe('mailto:a@x.test');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(' JaVa\tscript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('/relative')).toBeNull();
    expect(safeHref('ht\ttp://example.com')).toBeNull();
    expect(safeHref('https://example.com/\nfoo')).toBeNull();
    expect(safeHref('http://')).toBeNull();
    expect(safeHref('  https://example.com/a  ')).toBe('https://example.com/a');
  });

  it('keeps snake_case words and nested lists', () => {
    const blocks = parseMarkdown('use snake_case_name here\n\n- a\n  - b');
    expect(blocks[0]).toEqual({ t: 'para', c: [{ t: 'text', v: 'use snake_case_name here' }] });
    expect(blocks[1]!.t).toBe('list');
  });
});
