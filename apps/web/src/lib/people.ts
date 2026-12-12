import { useSyncExternalStore } from 'react';

/**
 * Who a name is, for the person marks: the owner ("You"), one of the three agents, another agent,
 * or another person. Names are matched without regard to case ("claude" and "Claude").
 */
export type PersonKind = 'owner' | 'claude' | 'gemini' | 'codex' | 'agent' | 'person';

export function personKind(name: string, hint?: 'agent'): PersonKind {
  const n = name.trim().toLowerCase();
  if (n === 'owner' || n === 'you') return 'owner';
  if (/claude|opus|sonnet|haiku|anthropic/.test(n)) return 'claude';
  if (/gemini|antigravity/.test(n)) return 'gemini';
  if (/codex|gpt|openai/.test(n)) return 'codex';
  if (hint === 'agent' || n === 'all' || /\bagents?\b|\bbot\b/.test(n)) return 'agent';
  return 'person';
}

/**
 * Pictures kept in this browser only: the owner's own picture (set from the task panel), and any
 * picture saved for an agent or person under its name. Never sent to the server.
 */
export const PICTURES_KEY = 'pharos-v2-people-pictures';
/** A stored picture is a small data URL, never more than this. */
export const PICTURE_MAX_BYTES = 64 * 1024;
const CHANGE_EVENT = 'pharos-people-pictures';

type Pictures = Record<string, string>;

function read(): Pictures {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PICTURES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Pictures) : {};
  } catch {
    return {};
  }
}

let cacheRaw: string | null | undefined;
let cache: Pictures = {};
function snapshot(): Pictures {
  const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(PICTURES_KEY);
  if (raw !== cacheRaw) {
    cacheRaw = raw;
    cache = read();
  }
  return cache;
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** The key a picture is kept under: the kind for the owner and the three agents, else the name. */
export function pictureKey(name: string, hint?: 'agent'): string {
  const kind = personKind(name, hint);
  return kind === 'agent' || kind === 'person' ? name.trim().toLowerCase() : kind;
}

export function usePicture(name: string, hint?: 'agent'): string | undefined {
  const all = useSyncExternalStore(subscribe, snapshot, () => ({}) as Pictures);
  const value = all[pictureKey(name, hint)];
  return typeof value === 'string' && value.startsWith('data:image/') ? value : undefined;
}

/** Saves (or with null removes) a picture; false when it is too large to keep. */
export function savePicture(name: string, dataUrl: string | null): boolean {
  if (dataUrl && (!dataUrl.startsWith('data:image/') || dataUrl.length > PICTURE_MAX_BYTES)) return false;
  const all = { ...read() };
  const key = pictureKey(name);
  if (dataUrl) all[key] = dataUrl;
  else delete all[key];
  try {
    if (Object.keys(all).length === 0) window.localStorage.removeItem(PICTURES_KEY);
    else window.localStorage.setItem(PICTURES_KEY, JSON.stringify(all));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return true;
}

/**
 * A picked image file made small: cropped square and drawn at 96 px (then 64 px) as JPEG, so a
 * phone photo fits under the 64 KB limit. Null when it still does not fit or cannot be read.
 */
export async function shrinkPicture(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('unreadable'));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) return null;
    for (const [size, quality] of [
      [96, 0.85],
      [96, 0.7],
      [64, 0.7],
    ] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(
        img,
        (img.naturalWidth - side) / 2,
        (img.naturalHeight - side) / 2,
        side,
        side,
        0,
        0,
        size,
        size,
      );
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.startsWith('data:image/') && data.length <= PICTURE_MAX_BYTES) return data;
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
