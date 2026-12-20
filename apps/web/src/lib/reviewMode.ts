import { useSyncExternalStore } from 'react';
import {
  DEFAULT_WORKSPACE_REVIEW_MODE,
  WorkspaceReviewModeSchema,
  type WorkspaceReviewMode,
} from '@pharos/schema';
import { redirectIfLoginRequired } from './serverInfo';

/**
 * The workspace review policy for action tasks, as Settings shows it.
 *
 * It is the owner's choice, stored by the server (`/api/settings/review-mode`) and never in the
 * browser: this store only mirrors the server's answer, so nothing saved locally can change it.
 */
export const REVIEW_MODES: readonly WorkspaceReviewMode[] = ['strict', 'solo'];

export const REVIEW_MODE_LABELS: Readonly<Record<WorkspaceReviewMode, string>> = {
  strict: 'Strict · Peer required',
  solo: 'Solo · Owner allowed',
};

/**
 * What each mode asks of a new action task. Strict requires a peer and leaves the owner optional;
 * Solo allows the owner as the only reviewer and still accepts peers. Neither changes a task's
 * own review rule (any one reviewer, or all).
 */
export const REVIEW_MODE_HINTS: Readonly<Record<WorkspaceReviewMode, string>> = {
  strict:
    'Every new action task needs at least one independent agent or peer reviewer; your own review is optional, and each task keeps its review rule (any one reviewer, or all)',
  solo: 'New action tasks can list you as the only reviewer, with no second agent needed; peer reviewers can still be added, and you confirm your reviews in Pharos before a task is done',
};

export const REVIEW_MODE_READ_ONLY_HINT = 'This workspace cannot change the review policy';
const SAVE_FAILED = 'Could not change the review policy';

export interface ReviewModeState {
  /** `strict` until the server says otherwise. */
  reviewMode: WorkspaceReviewMode;
  /** 'idle' before the first read; 'error' when the last read gave no usable answer. */
  load: 'idle' | 'loading' | 'ready' | 'error';
  /** False when the server cannot store the mode (read-only or custom storage). */
  writable: boolean;
  updatedAt: string | null;
  /** True while a change is on its way to the server. */
  saving: boolean;
}

export type SaveReviewModeResult = { ok: true } | { ok: false; message: string };

const INITIAL_STATE: ReviewModeState = {
  reviewMode: DEFAULT_WORKSPACE_REVIEW_MODE,
  load: 'idle',
  writable: false,
  updatedAt: null,
  saving: false,
};

let state: ReviewModeState = INITIAL_STATE;
const listeners = new Set<() => void>();
/** Counts reads so an older answer never replaces a newer one. */
let readSeq = 0;
let appliedReadSeq = 0;
/**
 * A read was asked for, or answered, while a change was being saved. No read is used then (the
 * save's own answer decides), so the server is read once more when the save settles: a change
 * made meanwhile by another window or process is shown instead of being lost.
 */
let pendingSyncWhileSaving = false;

function setState(next: ReviewModeState): void {
  state = next;
  for (const fn of listeners) fn();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): ReviewModeState {
  return state;
}

export function getReviewModeState(): ReviewModeState {
  return state;
}

/** Back to the unread default (tests, and when the workspace leaves the server). */
export function resetReviewModeCache(): void {
  readSeq = 0;
  appliedReadSeq = 0;
  pendingSyncWhileSaving = false;
  setState(INITIAL_STATE);
}

/**
 * Reads a `/api/settings/review-mode` answer. Anything but an exact `strict` or `solo` is no
 * answer at all (null), so a damaged response can never show or apply a looser policy.
 */
export function parseReviewModeResponse(
  json: unknown,
): Pick<ReviewModeState, 'reviewMode' | 'writable' | 'updatedAt'> | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const mode = WorkspaceReviewModeSchema.safeParse(o['reviewMode']);
  if (!mode.success) return null;
  return {
    reviewMode: mode.data,
    writable: o['writable'] === true,
    updatedAt: typeof o['updatedAt'] === 'string' ? o['updatedAt'] : null,
  };
}

/**
 * Live updates (`review_mode_updated`, a write by another Pharos process whether it arrives as
 * `external_db_commit` or as `syncPreferences` on an ordinary update, a reconnect): read the
 * server again, but only while a screen is showing the mode. Settings reads it when it opens.
 */
export function syncReviewModeIfShown(): void {
  if (listeners.size > 0) void refreshReviewMode();
}

/**
 * Reads the mode from the server. While a change is being saved nothing is read: the read is
 * noted and made once the save has settled (see `pendingSyncWhileSaving`).
 */
export async function refreshReviewMode(signal?: AbortSignal): Promise<void> {
  if (state.saving) {
    pendingSyncWhileSaving = true;
    return;
  }
  const seq = ++readSeq;
  if (state.load === 'idle') setState({ ...state, load: 'loading' });
  const settle = (next: Partial<ReviewModeState>) => {
    // A newer read or a save has answered since this read began: this answer is older, leave it.
    if (seq < appliedReadSeq) return;
    // A save began after this read: its own answer decides, then the server is read again.
    if (state.saving) {
      pendingSyncWhileSaving = true;
      return;
    }
    appliedReadSeq = seq;
    setState({ ...state, ...next });
  };
  try {
    const res = await fetch('/api/settings/review-mode', {
      headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
      cache: 'no-store',
      signal,
    });
    if (res.status === 401) {
      await redirectIfLoginRequired(res);
      settle({ load: 'error' });
      return;
    }
    const parsed = res.ok ? parseReviewModeResponse(await res.json()) : null;
    settle(parsed ? { ...parsed, load: 'ready' } : { load: 'error' });
  } catch {
    if (signal?.aborted) return;
    settle({ load: 'error' });
  }
}

/**
 * Owner change from Settings. The control shows the new mode at once; if the server refuses or
 * cannot be reached, it goes back to the mode it showed before and the server is read again.
 */
export async function saveReviewMode(next: WorkspaceReviewMode): Promise<SaveReviewModeResult> {
  if (state.saving) return { ok: false, message: '' };
  if (state.load !== 'ready') return { ok: false, message: SAVE_FAILED };
  if (!state.writable) return { ok: false, message: REVIEW_MODE_READ_ONLY_HINT };
  if (state.reviewMode === next) return { ok: true };

  const before = state;
  setState({ ...state, reviewMode: next, saving: true });
  const rollBack = (message: string): SaveReviewModeResult => {
    setState({ ...before, saving: false });
    // This read also stands in for any read that was held back while the save was on its way.
    pendingSyncWhileSaving = false;
    void refreshReviewMode();
    return { ok: false, message };
  };
  try {
    const res = await fetch('/api/settings/review-mode', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Pharos-UI': '1',
      },
      body: JSON.stringify({ reviewMode: next }),
    });
    if (res.status === 401) {
      await redirectIfLoginRequired(res);
      return rollBack(SAVE_FAILED);
    }
    if (!res.ok) {
      let message = SAVE_FAILED;
      try {
        const err = (await res.json()) as { error?: unknown };
        if (typeof err?.error === 'string' && err.error.trim()) message = err.error;
      } catch {
        // Keep the plain message when the error body is not JSON
      }
      return rollBack(message);
    }
    const parsed = parseReviewModeResponse(await res.json());
    if (!parsed) return rollBack(SAVE_FAILED);
    // Reads that started before this answer are older than it: only later reads may replace it.
    appliedReadSeq = readSeq + 1;
    setState({ ...parsed, load: 'ready', saving: false });
    // A read was held back during the save (a live event, or an older read's answer): the server
    // may hold a newer change from another window or process than this answer, so read it now.
    if (pendingSyncWhileSaving) {
      pendingSyncWhileSaving = false;
      void refreshReviewMode();
    }
    return { ok: true };
  } catch {
    return rollBack(SAVE_FAILED);
  }
}

/** The mirrored server state; `strict` and not writable until the server has answered. */
export function useReviewMode(): ReviewModeState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
