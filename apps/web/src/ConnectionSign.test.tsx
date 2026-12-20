import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECTION_WORD,
  ConnectionDot,
  PAUSE_AFTER_MS,
  useConnectionState,
} from './components/Marks';
import { STREAM_RETRY_MS, openLiveStream } from './state/workspace';

/**
 * The sign beside the Pharos name stays steady: the live server restarts after every update,
 * so a short drop of the live-update stream must not flip it to "paused" and back.
 */

function Sign({ mode, connected }: { mode: 'server' | 'offline'; connected: boolean }) {
  return <ConnectionDot state={useConnectionState(mode, connected)} />;
}

const sign = () => screen.getByRole('img');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('connection sign', () => {
  it('renders no element for a live connection', () => {
    const { container } = render(<ConnectionDot state="live" />);
    expect(container.firstChild).toBeNull();
  });

  it('waits 8 seconds of a drop before it can show paused', () => {
    expect(PAUSE_AFTER_MS).toBe(8000);
  });

  it('a 3 second drop never shows paused', () => {
    const { rerender } = render(<Sign mode="server" connected />);
    expect(screen.queryByRole('img')).toBeNull();

    rerender(<Sign mode="server" connected={false} />);
    expect(screen.queryByRole('img')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByRole('img')).toBeNull();

    rerender(<Sign mode="server" connected />);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('two short drops in a row do not add up to paused', () => {
    const { rerender } = render(<Sign mode="server" connected />);
    rerender(<Sign mode="server" connected={false} />);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    rerender(<Sign mode="server" connected />);
    rerender(<Sign mode="server" connected={false} />);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('a 9 second drop shows paused, and reconnecting clears it at once', () => {
    const { rerender } = render(<Sign mode="server" connected />);
    rerender(<Sign mode="server" connected={false} />);
    act(() => {
      vi.advanceTimersByTime(7999);
    });
    expect(screen.queryByRole('img')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1001);
    });
    expect(sign().getAttribute('aria-label')).toBe(CONNECTION_WORD.paused);
    expect(sign().getAttribute('title')).toBe(CONNECTION_WORD.paused);
    expect(sign().style.background).toBe('var(--danger)');

    rerender(<Sign mode="server" connected />);
    expect(screen.queryByRole('img')).toBeNull();

    // A later short drop starts counting from zero again.
    rerender(<Sign mode="server" connected={false} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('a stream the browser gave up on (a 502 while the server restarts) is opened again', () => {
    const made: FakeStream[] = [];
    class FakeStream {
      static CLOSED = 2;
      readyState = 0;
      closed = false;
      onerror: (() => void) | null = null;
      listeners = new Map<string, () => void>();
      constructor(public url: string) {
        made.push(this);
      }
      addEventListener(name: string, fn: () => void) {
        this.listeners.set(name, fn);
      }
      close() {
        this.closed = true;
        this.readyState = 2;
      }
    }
    vi.stubGlobal('EventSource', FakeStream);
    const calls: string[] = [];
    const seenReasons: Array<string | undefined> = [];
    const stop = openLiveStream({
      onConnected: () => calls.push('connected'),
      onUpdate: (detail) => {
        calls.push('update');
        seenReasons.push(detail?.reason);
      },
      onDrop: () => calls.push('drop'),
    });
    expect(made).toHaveLength(1);
    made[0]!.listeners.get('connected')!();

    // The browser retries by itself: no new stream.
    made[0]!.readyState = 0;
    made[0]!.onerror!();
    vi.advanceTimersByTime(STREAM_RETRY_MS * 2);
    expect(made).toHaveLength(1);

    // The browser gave up: a new stream after the wait.
    made[0]!.readyState = 2;
    made[0]!.onerror!();
    expect(made).toHaveLength(1);
    vi.advanceTimersByTime(STREAM_RETRY_MS);
    expect(made).toHaveLength(2);
    made[1]!.listeners.get('connected')!();
    made[1]!.listeners.get('workspace_updated')!();
    (made[1]!.listeners.get('workspace_updated')! as unknown as (ev: { data: string }) => void)({
      data: JSON.stringify({ seq: 2, reason: 'agent_connected' }),
    });
    expect(calls).toEqual(['connected', 'drop', 'drop', 'connected', 'update', 'update']);
    expect(seenReasons).toEqual([undefined, 'agent_connected']);

    stop();
    expect(made[1]!.closed).toBe(true);
    made[1]!.readyState = 2;
    made[1]!.onerror!();
    vi.advanceTimersByTime(STREAM_RETRY_MS * 2);
    expect(made).toHaveLength(2);
    vi.unstubAllGlobals();
  });

  it('sample mode is unchanged: the sample sign at once, with or without the stream', () => {
    const { rerender } = render(<Sign mode="offline" connected={false} />);
    expect(sign().getAttribute('title')).toBe(CONNECTION_WORD.sample);
    expect(sign().style.border).toContain('1.5px solid');
    expect(sign().style.background).toBe('');
    expect(sign().getAttribute('aria-label')).toBe(CONNECTION_WORD.sample);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(sign().getAttribute('aria-label')).toBe(CONNECTION_WORD.sample);
    rerender(<Sign mode="offline" connected />);
    expect(sign().getAttribute('aria-label')).toBe(CONNECTION_WORD.sample);
  });
});
