import {
  DocumentFieldValuesInputSchema,
  type DocumentFieldValuesInput,
  type DocumentFieldValuesMap,
} from '@pharos/schema';

export type FieldSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Validates the `values` payload from a `pharos:fields` postMessage.
 * Returns `null` if the payload is malformed, empty, or violates field key/length/count limits.
 */
export function parseReportFieldsPayload(raw: unknown): DocumentFieldValuesInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const parsed = DocumentFieldValuesInputSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (Object.keys(parsed.data).length === 0) return null;
  return parsed.data;
}

/**
 * Strips metadata (`updatedAt`, `updatedBy`) from stored `fieldValues`
 * into a flat `{ key: value }` map suitable for filling report inputs.
 */
export function toPlainFieldValues(
  fieldValues?: DocumentFieldValuesMap,
): DocumentFieldValuesInput {
  const out: DocumentFieldValuesInput = {};
  if (!fieldValues) return out;
  for (const [key, entry] of Object.entries(fieldValues)) {
    out[key] = entry.value;
  }
  return out;
}

const PENDING_PREFIX = 'pharos-v2-report-fields-pending:';

/** Answers for one report that the server has not saved yet, kept in this browser. */
export function loadPendingFields(docId: string): DocumentFieldValuesInput {
  try {
    const raw = window.localStorage.getItem(PENDING_PREFIX + docId);
    if (!raw) return {};
    return parseReportFieldsPayload(JSON.parse(raw)) ?? {};
  } catch {
    return {};
  }
}

export function savePendingFields(docId: string, values: DocumentFieldValuesInput): void {
  try {
    window.localStorage.setItem(PENDING_PREFIX + docId, JSON.stringify(values));
  } catch {
    // Storage full or blocked: the answers stay in memory until saved
  }
}

export function clearPendingFields(docId: string): void {
  try {
    window.localStorage.removeItem(PENDING_PREFIX + docId);
  } catch {
    // Nothing to clear
  }
}

/** Short content key for a report's HTML (length plus FNV-1a hash). */
export function hashHtml(html: string): string {
  let h = 2166136261;
  for (let i = 0; i < html.length; i++) {
    h ^= html.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${html.length}-${(h >>> 0).toString(36)}`;
}

const COUNTED_PREFIX = 'pharos-v2-report-fields-counted:';

/**
 * The field names the report last counted (shown, one per name), kept in this browser per
 * report and per version of its HTML, so the Library can show progress without opening it.
 */
export function saveCountedFields(docId: string, htmlKey: string, keys: readonly string[]): void {
  try {
    if (keys.length === 0) window.localStorage.removeItem(COUNTED_PREFIX + docId);
    else window.localStorage.setItem(COUNTED_PREFIX + docId, JSON.stringify({ h: htmlKey, keys }));
  } catch {
    // Storage full or blocked: the Library just shows no progress
  }
}

export function loadCountedFields(docId: string, htmlKey: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(COUNTED_PREFIX + docId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { h?: unknown; keys?: unknown };
    if (parsed.h !== htmlKey || !Array.isArray(parsed.keys)) return null;
    const keys = parsed.keys.filter((k): k is string => typeof k === 'string');
    return keys.length > 0 ? keys : null;
  } catch {
    return null;
  }
}

/** How many of `keys` hold an answer: non-empty text, or a tick box that was set either way. */
export function countAnswered(keys: readonly string[], fieldValues?: DocumentFieldValuesMap): number {
  if (!fieldValues) return 0;
  let n = 0;
  for (const key of keys) {
    const entry = Object.prototype.hasOwnProperty.call(fieldValues, key) ? fieldValues[key] : undefined;
    if (!entry) continue;
    if (typeof entry.value === 'boolean' || entry.value.trim() !== '') n++;
  }
  return n;
}
