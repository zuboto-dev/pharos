import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { normalizeVisualReportHtml, withPharosFrameStyle } from '@pharos/schema';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { scrollPageByWheel } from './components/HtmlReportFrame';

/** Gives an element a scroll box: its content height and width, its own size, and where it is now. */
function scrollBox(
  el: HTMLElement,
  box: { sh?: number; ch?: number; top?: number; sw?: number; cw?: number; left?: number },
) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: box.sh ?? 0 });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: box.ch ?? 0 });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: box.sw ?? 0 });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: box.cw ?? 0 });
  el.scrollTop = box.top ?? 0;
  el.scrollLeft = box.left ?? 0;
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: box.top ?? 0 });
  Object.defineProperty(el, 'scrollLeft', { configurable: true, writable: true, value: box.left ?? 0 });
}

describe('The report hands a wheel it cannot use to the page', () => {
  const posted: unknown[] = [];

  beforeAll(() => {
    // Run the injected report script with this test window as the frame; its parent collects messages
    const doc = normalizeVisualReportHtml('<p>Report</p>', 'Report');
    const script = /<script data-pharos-bridge="1">([\s\S]*?)<\/script>/.exec(doc)![1]!;
    const parent = { postMessage: (msg: unknown) => posted.push(msg) };
    const frameWindow = new Proxy(window, {
      get(target, key) {
        if (key === 'parent') return parent;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
      set(target, key, value) {
        return Reflect.set(target, key, value, target);
      },
    });
    new Function('window', script)(frameWindow);
  });

  beforeEach(() => {
    posted.length = 0;
    document.body.innerHTML = '';
  });

  const wheel = (target: Element, init: WheelEventInit) => {
    const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    // happy-dom's WheelEvent drops the modifier keys from its init: set them as a browser would
    for (const key of ['ctrlKey', 'metaKey'] as const) {
      if (init[key]) Object.defineProperty(ev, key, { value: true });
    }
    target.dispatchEvent(ev);
    return { prevented: ev.defaultPrevented, sent: posted.filter((m) => (m as { type?: string }).type === 'pharos:wheel') };
  };

  it('passes the wheel on over plain text, with its direction and step kind', () => {
    const p = document.createElement('p');
    p.textContent = 'Plain text';
    document.body.appendChild(p);
    const { prevented, sent } = wheel(p, { deltaY: 40, deltaMode: 1 });
    expect(prevented).toBe(true);
    expect(sent).toEqual([{ type: 'pharos:wheel', deltaY: 40, deltaMode: 1 }]);
  });

  it('leaves a mostly sideways wheel to the browser (two-finger swipe back and forward)', () => {
    const p = document.createElement('p');
    p.textContent = 'Plain text';
    document.body.appendChild(p);
    expect(wheel(p, { deltaX: -60 })).toEqual({ prevented: false, sent: [] });
    expect(wheel(p, { deltaX: 60, deltaY: 4 })).toEqual({ prevented: false, sent: [] });
    expect(wheel(p, { deltaX: -30, deltaY: 30 })).toEqual({ prevented: false, sent: [] });
  });

  it('a diagonal, mostly up-and-down wheel hands on only its up-and-down part', () => {
    const p = document.createElement('p');
    document.body.appendChild(p);
    const { prevented, sent } = wheel(p, { deltaX: -25, deltaY: 40, deltaMode: 0 });
    expect(prevented).toBe(true);
    expect(sent).toEqual([{ type: 'pharos:wheel', deltaY: 40, deltaMode: 0 }]);
  });

  it('a code block that can still scroll keeps the wheel; at its end it passes the wheel on', () => {
    const pre = document.createElement('pre');
    pre.style.overflowY = 'auto';
    const line = document.createElement('span');
    pre.appendChild(line);
    document.body.appendChild(pre);
    scrollBox(pre, { sh: 1000, ch: 200, top: 300 });

    expect(wheel(line, { deltaY: 40 })).toEqual({ prevented: false, sent: [] });
    expect(wheel(line, { deltaY: -40 })).toEqual({ prevented: false, sent: [] });

    // at its bottom edge, scrolling down goes to the page; scrolling up still stays in the block
    scrollBox(pre, { sh: 1000, ch: 200, top: 800 });
    expect(wheel(line, { deltaY: 40 }).prevented).toBe(true);
    expect(posted).toHaveLength(1);
    posted.length = 0;
    expect(wheel(line, { deltaY: -40 })).toEqual({ prevented: false, sent: [] });

    // at its top edge, scrolling up goes to the page
    scrollBox(pre, { sh: 1000, ch: 200, top: 0 });
    expect(wheel(line, { deltaY: -40 }).sent).toHaveLength(1);
  });

  it('a wide table scrolls sideways itself, but an up-and-down wheel over it moves the page', () => {
    const wrap = document.createElement('div');
    wrap.style.overflowX = 'auto';
    const cell = document.createElement('td');
    wrap.appendChild(cell);
    document.body.appendChild(wrap);
    scrollBox(wrap, { sw: 2400, cw: 800, left: 0, sh: 300, ch: 300 });

    expect(wheel(cell, { deltaX: 30, deltaY: 2 })).toEqual({ prevented: false, sent: [] });
    expect(wheel(cell, { deltaX: -30 })).toEqual({ prevented: false, sent: [] });
    expect(wheel(cell, { deltaX: 3, deltaY: 40 }).sent).toEqual([{ type: 'pharos:wheel', deltaY: 40, deltaMode: 0 }]);
    posted.length = 0;
    // at its right edge the sideways wheel is still left alone: the browser carries it on
    scrollBox(wrap, { sw: 2400, cw: 800, left: 1600, sh: 300, ch: 300 });
    expect(wheel(cell, { deltaX: 30 })).toEqual({ prevented: false, sent: [] });
  });

  it('a box that hides its overflow is not a scroll box', () => {
    const box = document.createElement('div');
    box.style.overflow = 'hidden';
    document.body.appendChild(box);
    scrollBox(box, { sh: 1000, ch: 200, top: 0 });
    expect(wheel(box, { deltaY: 40 }).sent).toHaveLength(1);
  });

  it('leaves Ctrl or Command with the wheel (zoom), a wheel already handled, and one that cannot be stopped', () => {
    const p = document.createElement('p');
    document.body.appendChild(p);
    expect(wheel(p, { deltaY: 40, ctrlKey: true })).toEqual({ prevented: false, sent: [] });
    expect(wheel(p, { deltaY: 40, metaKey: true })).toEqual({ prevented: false, sent: [] });
    expect(wheel(p, { deltaY: 40, cancelable: false })).toEqual({ prevented: false, sent: [] });
    const handled = (ev: Event) => ev.preventDefault();
    p.addEventListener('wheel', handled);
    expect(wheel(p, { deltaY: 40 }).sent).toEqual([]);
    p.removeEventListener('wheel', handled);
  });

  it('keeps the wheel when the frame itself can still scroll (a frame shorter than its report)', () => {
    const p = document.createElement('p');
    document.body.appendChild(p);
    const root = (document.scrollingElement ?? document.documentElement) as HTMLElement;
    scrollBox(root, { sh: 3000, ch: 900, top: 0 });
    try {
      expect(wheel(p, { deltaY: 40 })).toEqual({ prevented: false, sent: [] });
      expect(wheel(p, { deltaY: -40 }).sent).toHaveLength(1);
    } finally {
      scrollBox(root, {});
    }
  });
});

describe('The frame style never lets html or body become a scroll box', () => {
  it('overrides a report’s 100vh height and overflow on html and body', () => {
    const html = withPharosFrameStyle(
      '<html><head><style>html,body{height:100vh;overflow:auto}</style></head><body></body></html>',
    );
    expect(html).toContain('html,body{height:auto!important;max-height:none!important;overflow-y:visible!important}');
    expect(html.indexOf('overflow-y:visible!important')).toBeGreaterThan(html.indexOf('height:100vh'));
  });
});

describe('Pharos scrolls the page by a wheel the report passes on', () => {
  afterEach(() => cleanup());

  function setup() {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const frameWindow = iframe.contentWindow ?? ({} as Window);
    if (!iframe.contentWindow) {
      Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    }
    const send = (data: unknown, source: unknown = frameWindow) => {
      const event = new MessageEvent('message', { data });
      Object.defineProperty(event, 'source', { value: source });
      fireEvent(window, event);
    };
    const main = iframe.closest('main') as HTMLElement;
    main.style.overflowY = 'auto';
    scrollBox(main, { sh: 9000, ch: 900, top: 500 });
    const scrollBy = vi.fn((opts: ScrollToOptions) => {
      main.scrollTop += opts.top ?? 0;
    });
    Object.defineProperty(main, 'scrollBy', { configurable: true, value: scrollBy });
    return { iframe, main, send, scrollBy };
  }

  it('a pharos:wheel message scrolls the page around the report at once', () => {
    const { main, send, scrollBy } = setup();
    send({ type: 'pharos:wheel', deltaX: 0, deltaY: 120, deltaMode: 0 });
    expect(scrollBy).toHaveBeenCalledWith({ top: 120, behavior: 'instant' });
    expect(main.scrollTop).toBe(620);
    send({ type: 'pharos:wheel', deltaX: 0, deltaY: -3, deltaMode: 1 });
    expect(main.scrollTop).toBe(620 - 48);
    send({ type: 'pharos:wheel', deltaX: 0, deltaY: 1, deltaMode: 2 });
    expect(main.scrollTop).toBe(620 - 48 + 900);
  });

  it('never scrolls the page sideways, even when a message carries a sideways part', () => {
    const { main, send, scrollBy } = setup();
    main.scrollLeft = 0;
    send({ type: 'pharos:wheel', deltaX: 200, deltaY: 0, deltaMode: 0 });
    expect(scrollBy).not.toHaveBeenCalled();
    send({ type: 'pharos:wheel', deltaX: -90, deltaY: 120, deltaMode: 0 });
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy).toHaveBeenCalledWith({ top: 120, behavior: 'instant' });
    expect(main.scrollLeft).toBe(0);
  });

  it('ignores a wheel message from another window and one without a usable step', () => {
    const { send, scrollBy } = setup();
    send({ type: 'pharos:wheel', deltaY: 120 }, window);
    send({ type: 'pharos:wheel', deltaY: Number.NaN });
    send({ type: 'pharos:wheel', deltaY: '120' });
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('caps one step and falls back to the scroll position where scrollBy is missing', () => {
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    const frame = document.createElement('iframe');
    scroller.appendChild(frame);
    document.body.appendChild(scroller);
    scrollBox(scroller, { sh: 100_000, ch: 900, top: 0 });
    Object.defineProperty(scroller, 'scrollBy', { configurable: true, value: undefined });
    scrollPageByWheel(frame, { deltaY: 1e9, deltaMode: 0 });
    expect(scroller.scrollTop).toBe(4000);
    scroller.remove();
  });
});

describe('Each report measures its own height', () => {
  afterEach(() => cleanup());

  const heightFrom = (frame: HTMLIFrameElement, h: number) => {
    const win = frame.contentWindow ?? ({} as Window);
    if (!frame.contentWindow) Object.defineProperty(frame, 'contentWindow', { value: win, configurable: true });
    const event = new MessageEvent('message', { data: { type: 'pharos:height', height: h } });
    Object.defineProperty(event, 'source', { value: win });
    fireEvent(window, event);
  };

  it('a growth stop on one report does not hold the next report short (it would scroll inside itself)', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const first = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    let h = 1000;
    for (let i = 0; i < 30; i += 1) {
      h += 500;
      heightFrom(first, h);
    }
    expect(Number.parseInt(first.style.height, 10)).toBeLessThan(h);

    act(() => {
      window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_sched');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const next = screen.getByTitle('Permit Filing Schedule') as HTMLIFrameElement;
    // starts from the base height, not the previous report's
    expect(next.style.height).toBe('560px');
    heightFrom(next, 30_000);
    expect(next.style.height).toBe('30000px');
  });
});
