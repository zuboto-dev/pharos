import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Window as HappyDomWindow } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeVisualReportHtml } from '@pharos/schema';
import { App } from './App';
import {
  TOC_SCROLL_OFFSET_PX,
  computeActiveSectionIndex,
  computeSectionScrollTarget,
  parseReportSections,
} from './lib/reportToc';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

/**
 * Runs the actual injected Pharos bridge script from `normalizeVisualReportHtml`
 * inside an isolated happy-dom Window and returns every posted `pharos:sections` payload.
 */
function runBridgeInDom(
  bodyHtml: string,
  topsBySelector: Array<{ selector: string; tops: number[] }>,
) {
  const normalized = normalizeVisualReportHtml(`<body>${bodyHtml}</body>`, 'Bridge Test');
  const scriptMatch = normalized.match(
    /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i,
  );
  expect(scriptMatch).toBeTruthy();
  const bridgeCode = scriptMatch![1]!;

  const win = new HappyDomWindow();
  const posted: Array<{ type?: string; sections?: Array<{ title: string; top: number }> }> = [];

  try {
    win.document.body.innerHTML = bodyHtml;

    for (const { selector, tops } of topsBySelector) {
      const nodes = [...win.document.querySelectorAll(selector)];
      nodes.forEach((node, idx) => {
        const top = tops[idx] ?? 0;
        node.getBoundingClientRect = () =>
          ({
            top,
            bottom: top + 40,
            left: 0,
            right: 600,
            width: 600,
            height: 40,
            x: 0,
            y: top,
            toJSON: () => ({}),
          }) as unknown as ReturnType<typeof node.getBoundingClientRect>;
      });
    }

    const fakeParent = {
      postMessage: (msg: unknown) => {
        posted.push(msg as { type?: string; sections?: Array<{ title: string; top: number }> });
      },
    };
    Object.defineProperty(win, 'parent', { value: fakeParent, configurable: true });

    const runner = new Function('window', 'document', 'setTimeout', 'clearTimeout', bridgeCode);
    runner(win, win.document, setTimeout, clearTimeout);

    // Trigger load so the debounced sections message fires immediately (delay 0)
    win.dispatchEvent(new win.Event('load'));
    vi.advanceTimersByTime(100);

    return posted.filter((m) => m.type === 'pharos:sections');
  } finally {
    win.close();
  }
}

describe('Report bridge section discovery (pharos:sections)', () => {
  it('posts three sections with titles and increasing tops for data-section elements, ignoring nav and hidden', () => {
    vi.useFakeTimers();
    try {
      const html = `
        <nav><section data-section="Nav Skip">Nav</section></nav>
        <section data-section="Hidden Skip" hidden>Hidden</section>
        <section data-section="Display None Skip" style="display: none">Hidden</section>
        <section data-section="First point"><h2>Ignored H2</h2></section>
        <section data-section="Second point">Body</section>
        <section data-section="Third point">Body</section>
      `;
      const messages = runBridgeInDom(html, [
        { selector: 'section[data-section]', tops: [10, 20, 30, 140, 520, 960] },
      ]);

      expect(messages.length).toBeGreaterThanOrEqual(1);
      const latest = messages[messages.length - 1]!;
      expect(latest.sections).toEqual([
        { title: 'First point', top: 140 },
        { title: 'Second point', top: 520 },
        { title: 'Third point', top: 960 },
      ]);
      expect(latest.sections![0]!.top).toBeLessThan(latest.sections![1]!.top);
      expect(latest.sections![1]!.top).toBeLessThan(latest.sections![2]!.top);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to h2 elements when no data-section elements exist, and posts empty list when none exist', () => {
    vi.useFakeTimers();
    try {
      const h2Html = `
        <nav><h2>Nav Heading</h2></nav>
        <div hidden><h2>Hidden Heading</h2></div>
        <h2>Overview</h2>
        <h2>Cash flow</h2>
        <h2>Next steps</h2>
      `;
      const h2Messages = runBridgeInDom(h2Html, [
        { selector: 'h2', tops: [0, 10, 100, 420, 810] },
      ]);
      expect(h2Messages.length).toBeGreaterThanOrEqual(1);
      expect(h2Messages[h2Messages.length - 1]!.sections).toEqual([
        { title: 'Overview', top: 100 },
        { title: 'Cash flow', top: 420 },
        { title: 'Next steps', top: 810 },
      ]);

      const emptyMessages = runBridgeInDom('<article><h1>Only a headline</h1><p>No sections</p></article>', []);
      expect(emptyMessages.length).toBeGreaterThanOrEqual(1);
      expect(emptyMessages[emptyMessages.length - 1]!.sections).toEqual([]);

      // Truncates long titles to 80 chars and caps section count at 50
      const manySections = Array.from(
        { length: 60 },
        (_, i) => `<section data-section="${i === 0 ? 'Z'.repeat(110) : `Section ${i + 1}`}"></section>`,
      ).join('');
      const cappedMessages = runBridgeInDom(manySections, [
        { selector: 'section[data-section]', tops: Array.from({ length: 60 }, (_, i) => i * 100) },
      ]);
      const capped = cappedMessages[cappedMessages.length - 1]!.sections!;
      expect(capped).toHaveLength(50);
      expect(capped[0]!.title).toBe('Z'.repeat(80));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Report TOC pure helpers', () => {
  it('picks the active section nearest above viewport top plus offset', () => {
    const sections = [
      { title: 'One', top: 200 },
      { title: 'Two', top: 600 },
      { title: 'Three', top: 1100 },
    ];

    // Empty list -> -1
    expect(computeActiveSectionIndex({ sections: [], iframeTop: 100, scrollY: 0 })).toBe(-1);

    // Above the first section -> defaults to first section (0)
    expect(
      computeActiveSectionIndex({ sections, iframeTop: 100, scrollY: 0, offset: 80 }),
    ).toBe(0);

    // Section 1 starts at 300, section 2 at 700, section 3 at 1200
    expect(
      computeActiveSectionIndex({ sections, iframeTop: 100, scrollY: 500, offset: 80 }),
    ).toBe(0);
    expect(
      computeActiveSectionIndex({ sections, iframeTop: 100, scrollY: 620, offset: 80 }),
    ).toBe(1);
    expect(
      computeActiveSectionIndex({ sections, iframeTop: 100, scrollY: 900, offset: 80 }),
    ).toBe(1);
    expect(
      computeActiveSectionIndex({ sections, iframeTop: 100, scrollY: 1120, offset: 80 }),
    ).toBe(2);
    expect(
      computeActiveSectionIndex({ sections, iframeTop: 100, scrollY: 2000, offset: 80 }),
    ).toBe(2);
  });

  it('validates section payloads and computes smooth scroll target', () => {
    expect(parseReportSections('not-an-array')).toBeNull();
    expect(parseReportSections([{ title: 'Bad', top: Number.NaN }])).toBeNull();
    expect(parseReportSections([{ title: 'Bad', top: Number.POSITIVE_INFINITY }])).toBeNull();
    expect(parseReportSections([{ title: 123, top: 10 }])).toBeNull();

    const parsed = parseReportSections([
      { title: '  ' + 'X'.repeat(100) + '  ', top: 250 },
    ]);
    expect(parsed).toEqual([{ title: 'X'.repeat(80), top: 250 }]);

    expect(
      computeSectionScrollTarget({ iframeTop: 120, sectionTop: 640, offset: 76 }),
    ).toBe(684);
    expect(
      computeSectionScrollTarget({ iframeTop: 20, sectionTop: 10, offset: 76 }),
    ).toBe(0);
  });
});

describe('ReportReaderPage scroll-following TOC', () => {
  function setupReportPage() {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const frameWindow = iframe.contentWindow ?? ({} as Window);
    if (!iframe.contentWindow) {
      Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    }
    const postFrom = (source: Window, data: unknown) => {
      const event = new MessageEvent('message', { data });
      Object.defineProperty(event, 'source', { value: source });
      fireEvent(window, event);
    };
    return { iframe, frameWindow, postFrom };
  }

  it('shows 3 numbered entries for 3 sections, hides list for 1 section, ignores other windows, and scrolls on click', () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { iframe, frameWindow, postFrom } = setupReportPage();

    iframe.getBoundingClientRect = () =>
      ({
        top: 120,
        bottom: 2120,
        left: 0,
        right: 800,
        width: 800,
        height: 2000,
        x: 0,
        y: 120,
        toJSON: () => ({}),
      }) as DOMRect;

    // Message from a different window is ignored
    const otherWindow = {} as Window;
    postFrom(otherWindow, {
      type: 'pharos:sections',
      sections: [
        { title: 'Spoofed A', top: 100 },
        { title: 'Spoofed B', top: 500 },
        { title: 'Spoofed C', top: 900 },
      ],
    });
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();

    // Only 1 section -> no list rendered
    postFrom(frameWindow, {
      type: 'pharos:sections',
      sections: [{ title: 'Only Section', top: 100 }],
    });
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();

    // 3 valid sections from this iframe -> 3 numbered entries shown, and report itself never scrolls the page
    postFrom(frameWindow, {
      type: 'pharos:sections',
      sections: [
        { title: 'Two renewals carry 80% of the savings', top: 200 },
        { title: 'Sending the notice lifts runway', top: 640 },
        { title: 'Phase 2 is slipping', top: 1120 },
      ],
    });
    expect(scrollToSpy).not.toHaveBeenCalled();

    const tocNav = screen.getByRole('navigation', { name: 'Sections' });
    const buttons = within(tocNav).getAllByRole('button');
    // One button height from the shared scale (28 px): a long title is cut, the whole title in its tooltip
    for (const b of buttons) {
      expect(b.className).toContain('h-ctl-sm');
      expect(b.className).not.toMatch(/\bpy-/);
      expect(b.querySelector('.truncate')?.textContent).toBe(b.getAttribute('title'));
    }
    expect(buttons.map((b) => b.getAttribute('title'))).toEqual([
      'Two renewals carry 80% of the savings',
      'Sending the notice lifts runway',
      'Phase 2 is slipping',
    ]);
    expect(buttons).toHaveLength(3);
    expect(buttons[0]!.textContent).toContain('1');
    expect(buttons[0]!.textContent).toContain('Two renewals carry 80% of the savings');
    expect(buttons[1]!.textContent).toContain('2');
    expect(buttons[1]!.textContent).toContain('Sending the notice lifts runway');
    expect(buttons[2]!.textContent).toContain('3');
    expect(buttons[2]!.textContent).toContain('Phase 2 is slipping');

    // Clicking entry #2 calls window.scrollTo with iframeTop + sectionTop - offset
    fireEvent.click(buttons[1]!);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 120 + 640 - TOC_SCROLL_OFFSET_PX,
      behavior: 'smooth',
    });

    // Narrow-window top bar section menu also opens and jumps to selected section
    const menuTrigger = screen.getByRole('button', { name: /Jump to section/i });
    // One 28 px button with a resting hairline; its section name shows only from 768 px, so on a
    // phone it is the list mark and the number. No inline display or padding fights the classes.
    expect(menuTrigger.className).toContain('inline-flex');
    expect(menuTrigger.className).toContain('px-2');
    expect(menuTrigger.className).toContain('border-[var(--line)]');
    expect(menuTrigger.style.display).toBe('');
    const triggerTitle = menuTrigger.querySelector('[data-toc-trigger-title]')!;
    expect(triggerTitle.className).toContain('hidden');
    expect(triggerTitle.className).toContain('md:inline');
    expect(triggerTitle.className).toContain('max-w-36');
    fireEvent.click(menuTrigger);
    const menu = screen.getByRole('menu', { name: 'Jump to section' });
    const menuItems = within(menu).getAllByRole('menuitem');
    expect(menuItems).toHaveLength(3);
    fireEvent.click(menuItems[2]!);
    expect(scrollToSpy).toHaveBeenLastCalledWith({
      top: 120 + 1120 - TOC_SCROLL_OFFSET_PX,
      behavior: 'smooth',
    });
    expect(screen.queryByRole('menu', { name: 'Jump to section' })).toBeNull();
  });
});
