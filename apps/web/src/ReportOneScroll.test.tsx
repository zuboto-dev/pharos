import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup() {
  window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
  render(<App />);
  const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
  const frameWindow = iframe.contentWindow ?? ({} as Window);
  if (!iframe.contentWindow) {
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
  }
  const height = (h: number) => {
    const event = new MessageEvent('message', { data: { type: 'pharos:height', height: h } });
    Object.defineProperty(event, 'source', { value: frameWindow });
    fireEvent(window, event);
  };
  return { iframe, height };
}

describe('A report has one scroll bar: the page', () => {
  it('grows the frame to a long report’s full height, well past the old 4,200 px limit', () => {
    const { iframe, height } = setup();
    height(9800);
    expect(iframe.style.height).toBe('9800px');
    height(23000);
    expect(iframe.style.height).toBe('23000px');
    // shrinking still follows the report
    height(7000);
    expect(iframe.style.height).toBe('7000px');
  });

  it('stops growing when a report keeps growing with its frame (content sized to the window)', () => {
    vi.useFakeTimers();
    const { iframe, height } = setup();
    let h = 1000;
    for (let i = 0; i < 30; i += 1) {
      h += 500;
      height(h);
    }
    const frozen = Number.parseInt(iframe.style.height, 10);
    expect(frozen).toBeLessThan(h);
    expect(frozen).toBeGreaterThanOrEqual(1000 + 15 * 500);

    // A script-driven userAction message while the iframe is NOT focused cannot bypass the freeze guard
    const frameWindow = iframe.contentWindow!;
    const spoofedEv = new MessageEvent('message', {
      data: { type: 'pharos:height', height: frozen + 1200, userAction: true },
    });
    Object.defineProperty(spoofedEv, 'source', { value: frameWindow });
    fireEvent(window, spoofedEv);
    expect(Number.parseInt(iframe.style.height, 10)).toBe(frozen);

    // Once the owner actually focuses/clicks the iframe, a deliberate <details> toggle expands cleanly
    Object.defineProperty(document, 'activeElement', { value: iframe, configurable: true });
    try {
      const toggleEv = new MessageEvent('message', {
        data: { type: 'pharos:height', height: frozen + 1200, userAction: true },
      });
      Object.defineProperty(toggleEv, 'source', { value: frameWindow });
      fireEvent(window, toggleEv);
      expect(Number.parseInt(iframe.style.height, 10)).toBe(frozen + 1200);

      // Even while focused, spamming >3 userAction resizes within 2s re-freezes to prevent runaway loops
      for (let i = 1; i <= 5; i += 1) {
        const burstEv = new MessageEvent('message', {
          data: { type: 'pharos:height', height: frozen + 1200 + i * 500, userAction: true },
        });
        Object.defineProperty(burstEv, 'source', { value: frameWindow });
        fireEvent(window, burstEv);
      }
      expect(Number.parseInt(iframe.style.height, 10)).toBeLessThan(frozen + 1200 + 5 * 500);
    } finally {
      Object.defineProperty(document, 'activeElement', {
        value: document.body,
        configurable: true,
      });
    }
  });
});
