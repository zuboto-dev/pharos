import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileType } from '@pharos/schema';

export interface PharosPaths {
  homeDir: string;
  dbPath: string;
  filesDir: string;
  backupsDir: string;
}

function normalizeHomeInput(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // Ignore unexpanded MCPB template placeholders when an optional user_config field is unset
  if (/^\$\{user_config\.[^}]+\}$/.test(trimmed)) return undefined;
  if (trimmed === '~' || trimmed === '${HOME}') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  if (trimmed.startsWith('${HOME}/') || trimmed.startsWith('${HOME}\\')) {
    return join(homedir(), trimmed.slice('${HOME}/'.length));
  }
  return trimmed;
}

export function resolvePharosPaths(homeOverride?: string): PharosPaths {
  const rawHome =
    normalizeHomeInput(homeOverride) ??
    normalizeHomeInput(process.env['PHAROS_HOME']) ??
    join(homedir(), '.pharos-v2');
  const homeDir = resolve(rawHome);
  const filesDir = join(homeDir, 'files');
  const backupsDir = join(homeDir, 'backups');
  const dbPath = join(homeDir, 'pharos.db');
  return { homeDir, dbPath, filesDir, backupsDir };
}

export function ensurePharosDirs(paths: PharosPaths): void {
  mkdirSync(paths.homeDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.filesDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.backupsDir, { recursive: true, mode: 0o700 });
}

export function sanitizeSegment(input: string, fallback = 'item'): string {
  const cleaned = input
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/-+/g, '-')
    .slice(0, 96);
  return cleaned || fallback;
}

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'project'
  );
}

/**
 * Resolves a relative storage key strictly inside `filesDir`.
 * Throws if path traversal escapes `filesDir`.
 */
export function resolveSafeStoragePath(filesDir: string, storageKey: string): string {
  const root = resolve(filesDir);
  const target = resolve(root, storageKey);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || rel.includes('\0') || target === root) {
    throw new Error('Invalid storage path: escapes Pharos files directory');
  }
  return target;
}

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/plain; charset=utf-8', // Serve attached .html files as plain text on /api/files for safety
};

export function inferMimeType(filename: string, explicit?: string): string {
  if (explicit && explicit.trim()) {
    // Prevent active HTML/JS execution through raw file downloads
    if (/text\/html|application\/xhtml|javascript/i.test(explicit)) {
      return 'text/plain; charset=utf-8';
    }
    return explicit.trim();
  }
  const ext = extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function inferFileType(filename: string, explicit?: FileType): FileType {
  if (explicit) return explicit;
  const ext = extname(filename).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.csv', '.tsv', '.xlsx', '.xls', '.numbers'].includes(ext)) return 'spreadsheet';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image';
  if (['.mp4', '.m4v', '.webm', '.mov', '.ogv'].includes(ext)) return 'video';
  if (['.mp3', '.wav', '.m4a', '.ogg', '.opus', '.flac'].includes(ext)) return 'audio';
  if (['.md', '.txt', '.note'].includes(ext)) return 'note';
  return 'document';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Returns true when the given ESM module URL is the process entrypoint, resolving symlinks
 * so `bin` wrappers and `tsx` invocations match reliably.
 */
export function isDirectExecution(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(resolve(entry));
  } catch {
    return resolve(fileURLToPath(metaUrl)) === resolve(entry);
  }
}
