import { useSyncExternalStore } from 'react';

export const TOUR_DONE_KEY = 'pharos-v2-tour-done';
export const TOUR_STEP_COUNT = 5;

export interface OnboardingTourState {
  active: boolean;
  stepIndex: number;
  projectId: string | null;
}

const INITIAL: OnboardingTourState = {
  active: false,
  stepIndex: 0,
  projectId: null,
};

let state: OnboardingTourState = INITIAL;
const listeners = new Set<() => void>();

function emit(next: OnboardingTourState) {
  state = next;
  for (const fn of listeners) fn();
}

export function isTourCompleted(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(TOUR_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markTourCompleted(done = true): void {
  try {
    if (typeof window === 'undefined') return;
    if (done) window.localStorage.setItem(TOUR_DONE_KEY, '1');
    else window.localStorage.removeItem(TOUR_DONE_KEY);
  } catch {
    // Ignore storage failures
  }
}

export const onboardingTour = {
  start: (projectId?: string | null) => {
    emit({ active: true, stepIndex: 0, projectId: projectId ?? null });
  },
  goTo: (stepIndex: number) => {
    if (!state.active) return;
    const clamped = Math.max(0, Math.min(TOUR_STEP_COUNT - 1, stepIndex));
    emit({ ...state, stepIndex: clamped });
  },
  next: () => {
    if (!state.active) return;
    if (state.stepIndex >= TOUR_STEP_COUNT - 1) {
      markTourCompleted(true);
      emit(INITIAL);
      return;
    }
    emit({ ...state, stepIndex: state.stepIndex + 1 });
  },
  prev: () => {
    if (!state.active || state.stepIndex <= 0) return;
    emit({ ...state, stepIndex: state.stepIndex - 1 });
  },
  close: (markDone = true) => {
    if (markDone) markTourCompleted(true);
    emit(INITIAL);
  },
  reset: () => {
    markTourCompleted(false);
    emit(INITIAL);
  },
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  getSnapshot: () => state,
};

export function useOnboardingTour(): OnboardingTourState {
  return useSyncExternalStore(onboardingTour.subscribe, onboardingTour.getSnapshot);
}
