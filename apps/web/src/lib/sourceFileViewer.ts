/*
 * Pure helpers for the in-app source file viewer: which kind of view a stored file gets, a
 * size-capped text reader, a CSV/TSV parser and a small Markdown parser. No React, no DOM.
 */
import type { AttachedFile } from '@pharos/schema';

export type SourceViewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'markdown'
  | 'json'
  | 'csv'
  | 'tsv'
  | 'html'
  | 'code'
  | 'text'
  | 'unsupported';

/** Largest text read for an inline preview; past it the viewer offers the download. */
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
/** Rows a CSV/TSV table shows before it says how many more there are. */
export const MAX_TABLE_ROWS = 500;

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico']);
const VIDEO_EXT = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac']);
const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'c', 'cpp', 'h',
  'css', 'scss', 'sql', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml', 'xml', 'ini', 'conf', 'env',
]);
const TEXT_EXT = new Set(['txt', 'log']);
const CODE_MIME = new Set([
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/typescript',
  'application/x-sh',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
]);
const GENERIC_MIME = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

/** Lower-case extension of a file name; ".env" counts as "env". */
export function fileExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot < 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function kindFromExtension(ext: string): SourceViewKind | null {
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'json') return 'json';
  if (ext === 'csv') return 'csv';
  if (ext === 'tsv') return 'tsv';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (CODE_EXT.has(ext)) return 'code';
  if (TEXT_EXT.has(ext)) return 'text';
  return null;
}

/** Which view a stored file gets: from its MIME type, then its name, then its file type. */
export function classifySourceFile(
  file: Pick<AttachedFile, 'name' | 'mimeType' | 'fileType'>,
): SourceViewKind {
  const mime = (file.mimeType ?? '').split(';')[0]!.trim().toLowerCase();
  const ext = fileExtension(file.name);
  const byExt = kindFromExtension(ext);

  if (!GENERIC_MIME.has(mime)) {
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'application/json' || mime.endsWith('+json')) return 'json';
    if (mime === 'text/markdown' || mime === 'text/x-markdown') return 'markdown';
    if (mime === 'text/csv') return 'csv';
    if (mime === 'text/tab-separated-values') return 'tsv';
    if (mime === 'text/html') return 'html';
    if (CODE_MIME.has(mime) || mime.endsWith('+xml')) return 'code';
    if (mime.startsWith('text/')) {
      // text/plain on a .md or .csv file still gets its richer view, but never a picture or PDF
      return byExt && isTextKind(byExt) ? byExt : 'text';
    }
    return 'unsupported';
  }
  if (byExt) return byExt;
  if (!mime && file.fileType === 'image') return 'image';
  if (!mime && file.fileType === 'video') return 'video';
  if (!mime && file.fileType === 'audio') return 'audio';
  if (!mime && file.fileType === 'pdf') return 'pdf';
  return 'unsupported';
}

/** Words for the kind, in the viewer's header. */
export function sourceKindLabel(kind: SourceViewKind): string {
  switch (kind) {
    case 'image':
      return 'Image';
    case 'video':
      return 'Video';
    case 'audio':
      return 'Audio';
    case 'pdf':
      return 'PDF';
    case 'markdown':
      return 'Markdown';
    case 'json':
      return 'JSON';
    case 'csv':
      return 'CSV';
    case 'tsv':
      return 'TSV';
    case 'html':
      return 'HTML source';
    case 'code':
      return 'Source code';
    case 'text':
      return 'Text';
    default:
      return 'File';
  }
}

export function isTextKind(kind: SourceViewKind): boolean {
  return (
    kind !== 'image' &&
    kind !== 'video' &&
    kind !== 'audio' &&
    kind !== 'pdf' &&
    kind !== 'unsupported'
  );
}

/** "512 KB", "1.4 MB": the cap and sizes in words. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------------------------------------
 * Text reading with a byte cap
 * ---------------------------------------------------------------------------------------------- */

export interface CappedText {
  text: string;
  truncated: boolean;
}

interface ReadableLike {
  body?: { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null;
  text: () => Promise<string>;
}

/**
 * Reads at most `cap` bytes of a response body. With a stream it stops at the cap and cancels
 * the rest; without one (some test doubles) it reads the text and cuts it at the cap.
 */
export async function readTextCapped(
  response: ReadableLike,
  cap: number = MAX_TEXT_PREVIEW_BYTES,
): Promise<CappedText> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const full = await response.text();
    const bytes = new TextEncoder().encode(full);
    if (bytes.byteLength <= cap) return { text: full, truncated: false };
    return { text: new TextDecoder().decode(bytes.subarray(0, cap)), truncated: true };
  }
  const decoder = new TextDecoder();
  let text = '';
  let read = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    const room = cap - read;
    if (value.byteLength > room) {
      text += decoder.decode(value.subarray(0, room), { stream: true });
      truncated = true;
      break;
    }
    // A stream that ends exactly at the cap is whole: the next read says done
    read += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  if (truncated) {
    try {
      await reader.cancel();
    } catch {
      // The stream may already be closed; nothing more to read either way.
    }
  }
  return { text, truncated };
}

/** Text with a NUL character is a binary file read as text. */
export function looksBinary(text: string): boolean {
  return text.includes('\u0000');
}

/** Valid JSON, printed with two-space indentation; null when it does not parse. */
export function prettyJson(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

export function countLines(text: string): number {
  if (!text) return 0;
  const n = text.split(/\r\n|\r|\n/).length;
  return /(\r\n|\r|\n)$/.test(text) ? n - 1 : n;
}

/* ------------------------------------------------------------------------------------------------
 * CSV / TSV (RFC 4180: quoted fields, "" inside quotes, separators and line breaks inside quotes,
 * CRLF or LF line ends)
 * ---------------------------------------------------------------------------------------------- */

export function parseDelimited(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  while (i < src.length) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
      i += 1;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      i += 1;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += ch === '\r' && src[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/* ------------------------------------------------------------------------------------------------
 * Markdown: a small block and inline parser. The output is data; the viewer turns it into React
 * elements, so no HTML string is ever put on the page.
 * ---------------------------------------------------------------------------------------------- */

export type MdInline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong'; c: MdInline[] }
  | { t: 'em'; c: MdInline[] }
  | { t: 'link'; href: string | null; c: MdInline[] };

export type MdBlock =
  | { t: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; c: MdInline[] }
  | { t: 'para'; c: MdInline[] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; c: MdBlock[] }
  | { t: 'list'; ordered: boolean; start: number; items: MdBlock[][] }
  | { t: 'hr' };

/** Only http(s) and mailto links open; everything else (javascript:, data:, relative) is text. */
export function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  // A control character inside the address (a tab, a line break) is never a real link
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return null;
  return trimmed;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])\s+(.*)$/;

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);
}

export function parseMarkdown(text: string, depth = 0): MdBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) {
        body.push(lines[i]!);
        i += 1;
      }
      i += 1; // the closing fence (or the end)
      blocks.push({ t: 'code', lang: fence[2] ?? '', v: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ t: 'heading', level, c: parseInline(heading[2] ?? '') });
      i += 1;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ t: 'hr' });
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim()) {
        const m = QUOTE.exec(lines[i]!);
        body.push(m ? m[1]! : lines[i]!);
        i += 1;
      }
      blocks.push({ t: 'quote', c: depth < 8 ? parseMarkdown(body.join('\n'), depth + 1) : [] });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]!);
      const start = ordered ? Number.parseInt(item[2]!, 10) : 1;
      const items: string[][] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const m = LIST_ITEM.exec(cur);
        if (m && /\d/.test(m[2]!) === ordered) {
          items.push([m[3]!]);
          i += 1;
          continue;
        }
        if (!cur.trim()) {
          // A blank line ends the list unless the next line is indented under the item
          const next = lines[i + 1];
          if (next !== undefined && /^\s{2,}\S/.test(next)) {
            items[items.length - 1]!.push('');
            i += 1;
            continue;
          }
          break;
        }
        if (/^\s{2,}\S/.test(cur)) {
          items[items.length - 1]!.push(cur.replace(/^\s{2,4}/, ''));
          i += 1;
          continue;
        }
        if (startsBlock(cur)) break;
        items[items.length - 1]!.push(cur); // a lazy continuation line
        i += 1;
      }
      blocks.push({
        t: 'list',
        ordered,
        start,
        items: items.map((body) => (depth < 8 ? parseMarkdown(body.join('\n'), depth + 1) : [])),
      });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!)) {
      para.push(lines[i]!.trim());
      i += 1;
    }
    blocks.push({ t: 'para', c: parseInline(para.join('\n')) });
  }
  return blocks;
}

function pushText(out: MdInline[], v: string) {
  const last = out[out.length - 1];
  if (last && last.t === 'text') last.v += v;
  else out.push({ t: 'text', v });
}

export function parseInline(src: string, depth = 0): MdInline[] {
  const out: MdInline[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length && /[\\`*_[\]()#>!-]/.test(src[i + 1]!)) {
      pushText(out, src[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(src.slice(i))![0];
      const end = src.indexOf(run, i + run.length);
      if (end > 0) {
        out.push({ t: 'code', v: src.slice(i + run.length, end).replace(/^ (.*) $/, '$1') });
        i = end + run.length;
        continue;
      }
    }
    // snake_case words keep their underscores
    const intraword = ch === '_' && i > 0 && /[\p{L}\p{N}]/u.test(src[i - 1]!);
    if (depth < 6 && (ch === '*' || ch === '_') && !intraword) {
      const double = src[i + 1] === ch;
      const marker = double ? ch + ch : ch;
      const end = src.indexOf(marker, i + marker.length + 1);
      if (end > 0 && src[i + marker.length] !== ' ' && src[end - 1] !== ' ') {
        const inner = parseInline(src.slice(i + marker.length, end), depth + 1);
        out.push(double ? { t: 'strong', c: inner } : { t: 'em', c: inner });
        i = end + marker.length;
        continue;
      }
    }
    if (ch === '[' && depth < 6) {
      const m = /^\[([^\]]*)\]\(\s*([^\s)]*)(?:\s+"[^"]*")?\s*\)/.exec(src.slice(i));
      if (m) {
        out.push({ t: 'link', href: safeHref(m[2]!), c: parseInline(m[1]!, depth + 1) });
        i += m[0].length;
        continue;
      }
    }
    pushText(out, ch);
    i += 1;
  }
  return out;
}
