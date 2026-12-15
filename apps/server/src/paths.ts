import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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

function resolveCanonicalWithNonExistentTail(targetPath: string): string {
  const abs = resolve(targetPath);
  const missingParts: string[] = [];
  let current = abs;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return abs;
    }
    missingParts.unshift(relative(parent, current));
    current = parent;
  }
  const canonicalExisting = realpathSync(current);
  return missingParts.length > 0 ? join(canonicalExisting, ...missingParts) : canonicalExisting;
}

function isStrictSubpath(parentCanonical: string, childCanonical: string): boolean {
  const rel = relative(parentCanonical, childCanonical);
  return Boolean(rel && !rel.startsWith('..') && !isAbsolute(rel) && childCanonical !== parentCanonical);
}

/**
 * Parses a delimiter-separated list of server-local directories (e.g. `PHAROS_IMPORT_ROOTS`)
 * from which `sourcePath` imports are explicitly permitted.
 */
export function parseImportRoots(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(delimiter)) {
    const expanded = normalizeHomeInput(part);
    if (!expanded) continue;
    const resolved = resolve(expanded);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

export type SafeImportSourceResult =
  | { ok: true; canonicalPath: string }
  | { ok: false; code: 'invalid' | 'outside_roots' | 'not_found'; message: string };

/**
 * Resolves a `sourcePath` using `realpathSync` and enforces strict canonical containment
 * inside one of the explicitly configured `importRoots` (rejecting symlink traversal).
 */
export function resolveSafeImportSourcePath(
  sourcePath: string,
  importRoots: readonly string[],
): SafeImportSourceResult {
  const trimmed = sourcePath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, code: 'invalid', message: 'Invalid sourcePath.' };
  }

  const absSource = resolve(trimmed);
  const canonicalRoots: string[] = [];
  for (const rawRoot of importRoots) {
    const expanded = normalizeHomeInput(rawRoot);
    if (!expanded) continue;
    try {
      const canonical = realpathSync(resolve(expanded));
      if (lstatSync(canonical).isDirectory()) {
        canonicalRoots.push(canonical);
      }
    } catch {
      // Ignore non-existent configured import roots
    }
  }

  if (canonicalRoots.length === 0) {
    return {
      ok: false,
      code: 'outside_roots',
      message: 'No existing directories are configured in PHAROS_IMPORT_ROOTS.',
    };
  }

  let targetExists = false;
  let canonicalCandidate: string;
  try {
    canonicalCandidate = realpathSync(absSource);
    targetExists = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      canonicalCandidate = resolveCanonicalWithNonExistentTail(absSource);
      targetExists = false;
    } else {
      return {
        ok: false,
        code: 'outside_roots',
        message: 'Source path cannot be resolved within configured PHAROS_IMPORT_ROOTS.',
      };
    }
  }

  const allowed = canonicalRoots.some((root) => isStrictSubpath(root, canonicalCandidate));
  if (!allowed) {
    return {
      ok: false,
      code: 'outside_roots',
      message:
        'Source path resolves outside configured PHAROS_IMPORT_ROOTS. Upload bytes with contentText, contentBase64, or PUT /api/files/:id/content instead.',
    };
  }

  if (!targetExists) {
    return {
      ok: false,
      code: 'not_found',
      message: `Source file not found on the Pharos server host: ${sourcePath}. If Pharos is running on a remote host or container, pass contentBase64 or contentText to upload a stored copy instead of sourcePath, or register a Source Map pointer using location and locationType.`,
    };
  }

  return { ok: true, canonicalPath: canonicalCandidate };
}

/**
 * Resolves a relative storage key strictly inside `filesDir`, enforcing canonical parent
 * containment via `realpathSync` and rejecting symlinked directories or files.
 * Throws if path traversal or symlink redirection escapes `filesDir`.
 */
export function resolveSafeStoragePath(filesDir: string, storageKey: string): string {
  if (!storageKey || storageKey.includes('\0') || isAbsolute(storageKey)) {
    throw new Error('Invalid storage path: escapes Pharos files directory');
  }
  const root = resolve(filesDir);
  const target = resolve(root, storageKey);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('\0') || target === root) {
    throw new Error('Invalid storage path: escapes Pharos files directory');
  }

  // Reject a symlinked filesDir root itself
  try {
    const rootStat = lstatSync(root);
    if (rootStat.isSymbolicLink()) {
      throw new Error(
        'Invalid storage path: escapes Pharos files directory (files directory cannot be a symlink)',
      );
    }
    if (!rootStat.isDirectory()) {
      throw new Error('Invalid storage path: Pharos files root is not a directory');
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') throw err;
  }

  const canonicalRoot = resolveCanonicalWithNonExistentTail(root);

  // Walk every segment inside filesDir and reject any symlinked parent dir or target file
  const segments = rel.split(sep).filter(Boolean);
  let cur = root;
  let deepestExisting = existsSync(root) ? root : null;
  let deepestIndex = -1;

  for (let i = 0; i < segments.length; i++) {
    cur = join(cur, segments[i]!);
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new Error(
          'Invalid storage path: symlinks are not permitted inside Pharos files directory',
        );
      }
      if (i < segments.length - 1 && !st.isDirectory()) {
        throw new Error('Invalid storage path: parent path inside Pharos files directory is not a directory');
      }
      deepestExisting = cur;
      deepestIndex = i;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        break;
      }
      throw err;
    }
  }

  let canonicalTarget: string;
  if (deepestExisting) {
    const canonicalExisting = realpathSync(deepestExisting);
    if (
      canonicalExisting !== canonicalRoot &&
      !isStrictSubpath(canonicalRoot, canonicalExisting)
    ) {
      throw new Error('Invalid storage path: escapes Pharos files directory');
    }
    const remaining = segments.slice(deepestIndex + 1);
    canonicalTarget =
      remaining.length > 0 ? join(canonicalExisting, ...remaining) : canonicalExisting;
  } else {
    canonicalTarget = join(canonicalRoot, ...segments);
  }

  if (!isStrictSubpath(canonicalRoot, canonicalTarget)) {
    throw new Error('Invalid storage path: escapes Pharos files directory');
  }
  return canonicalTarget;
}

/**
 * Creates the parent directory for a storage key inside `filesDir` and validates canonical
 * non-symlink confinement both before and after directory creation.
 */
export function ensureSafeStorageParentDir(filesDir: string, storageKey: string): string {
  const initialTarget = resolveSafeStoragePath(filesDir, storageKey);
  mkdirSync(dirname(initialTarget), { recursive: true, mode: 0o700 });
  return resolveSafeStoragePath(filesDir, storageKey);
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
  '.vtt': 'text/vtt; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/plain; charset=utf-8', // Serve attached HTML files as plain text on /api/files for safety
  '.htm': 'text/plain; charset=utf-8',
  '.xhtml': 'text/plain; charset=utf-8',
};

export function sanitizeExplicitMimeType(explicit?: string): string | undefined {
  if (!explicit) return undefined;
  const cleaned = explicit.replace(/[\r\n\0]+/g, '').trim();
  return cleaned || undefined;
}

export function inferMimeType(filename: string, explicit?: string): string {
  const cleaned = sanitizeExplicitMimeType(explicit);
  if (cleaned) {
    // Prevent active HTML/JS execution through raw file downloads
    if (/text\/html|application\/xhtml|javascript|ecmascript/i.test(cleaned)) {
      return 'text/plain; charset=utf-8';
    }
    return cleaned;
  }
  const ext = extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

const ACTIVE_MEDIA_TYPES = new Set([
  'image/svg+xml',
  'image/svg',
  'text/html',
  'application/xhtml+xml',
  'application/xml',
  'text/xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'text/ecmascript',
  'application/ecmascript',
  'application/x-shockwave-flash',
]);

const ACTIVE_EXTENSIONS = new Set([
  '.svg',
  '.svgz',
  '.html',
  '.htm',
  '.xhtml',
  '.xml',
  '.js',
  '.mjs',
  '.cjs',
  '.swf',
]);

const SAFE_INLINE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'image/x-icon',
]);

const SAFE_INLINE_TEXT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tab-separated-values',
  'text/vtt',
  'application/json',
]);

/**
 * Returns true ONLY for safe passive media/image/subtitle formats eligible for
 * signed opaque-origin report media grants (`video/*`, `audio/*`, `text/vtt`, and
 * raster images — strictly excluding SVG, HTML, scripts, PDFs, and arbitrary documents).
 */
export function isSafeReportMediaMime(
  filename: string,
  mimeType: string,
  rawMimeType?: string,
): boolean {
  const policy = classifyFileDeliveryPolicy(filename, mimeType, rawMimeType);
  if (policy.disposition !== 'inline') return false;
  const mediaType = (mimeType.split(';')[0] ?? '').trim().toLowerCase();
  return (
    mediaType.startsWith('video/') ||
    mediaType.startsWith('audio/') ||
    mediaType === 'text/vtt' ||
    SAFE_INLINE_IMAGE_TYPES.has(mediaType)
  );
}

export interface FileDeliveryPolicy {
  disposition: 'inline' | 'attachment';
  csp: string;
}

/**
 * Classifies how `GET /api/files/:id/content` should deliver a stored file:
 * - Active/executable formats (SVG, HTML, XHTML, XML, JS) ALWAYS force `attachment`
 *   plus `Content-Security-Policy: default-src 'none'; sandbox` so direct navigation
 *   can never execute script under the Pharos app origin.
 * - Safe inline preview formats (raster images, video, audio, PDF, plain text/data)
 *   retain inline viewing with strict Content-Security-Policy headers.
 */
export interface OpenedRegularFile {
  fd: number;
  size: number;
}

/**
 * Opens an existing file read-only without following symlinks (`O_NOFOLLOW`) and without
 * blocking on named pipes/FIFOs (`O_NONBLOCK`), verifies `fstatSync(fd).isFile()` on the
 * same open file descriptor, and (when `confinementDir` is supplied) re-verifies canonical
 * ancestor containment + `(dev, ino)` identity after open to narrow ancestor-swap races
 * within portable Node.js `node:fs` semantics.
 */
export function openRegularFileReadOnlyNoFollow(
  absPath: string,
  confinementDir?: string,
): OpenedRegularFile {
  // Reject a symlinked confinementDir itself, then resolve OS-level parent aliases (e.g. /var -> /private/var on macOS)
  let canonicalConfinement: string | null = null;
  let storageKey: string | null = null;
  if (confinementDir) {
    const resolvedRoot = resolve(confinementDir);
    const rootStat = lstatSync(resolvedRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error('Invalid storage path: Pharos files directory cannot be a symlink');
    }
    canonicalConfinement = realpathSync(resolvedRoot);
    storageKey = relative(canonicalConfinement, resolve(absPath));
    resolveSafeStoragePath(canonicalConfinement, storageKey);
  }
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const nonBlock = fsConstants.O_NONBLOCK ?? 0;
  const fd = openSync(absPath, fsConstants.O_RDONLY | noFollow | nonBlock);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      const err = new Error(`Refusing to open non-regular file: ${absPath}`) as NodeJS.ErrnoException;
      err.code = 'ENOTREG';
      throw err;
    }
    if (canonicalConfinement && storageKey !== null) {
      const verifiedAbs = resolveSafeStoragePath(canonicalConfinement, storageKey);
      const postStat = lstatSync(verifiedAbs);
      if (postStat.isSymbolicLink() || !postStat.isFile() || postStat.dev !== st.dev || postStat.ino !== st.ino) {
        const err = new Error(
          `Refusing to open file after concurrent path or inode change: ${absPath}`,
        ) as NodeJS.ErrnoException;
        err.code = 'ELOOP';
        throw err;
      }
    }
    return { fd, size: st.size };
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // Ignore close failure
    }
    throw err;
  }
}

export function classifyFileDeliveryPolicy(
  filename: string,
  mimeType: string,
  rawMimeType?: string,
): FileDeliveryPolicy {
  const mediaType = (mimeType.split(';')[0] ?? '').trim().toLowerCase();
  const rawMediaType = ((rawMimeType ?? '').split(';')[0] ?? '').trim().toLowerCase();
  const ext = extname(filename).toLowerCase();

  const isActiveMime = (mt: string) =>
    Boolean(mt) &&
    (ACTIVE_MEDIA_TYPES.has(mt) ||
      mt.includes('svg') ||
      /text\/html|application\/xhtml|javascript|ecmascript/i.test(mt));

  if (isActiveMime(mediaType) || isActiveMime(rawMediaType) || ACTIVE_EXTENSIONS.has(ext)) {
    return {
      disposition: 'attachment',
      csp: "default-src 'none'; sandbox",
    };
  }

  if (mediaType === 'application/pdf') {
    return {
      disposition: 'inline',
      csp: "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
    };
  }

  if (mediaType.startsWith('video/') || mediaType.startsWith('audio/')) {
    return {
      disposition: 'inline',
      csp: "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; object-src 'none'; frame-ancestors 'self'",
    };
  }

  if (SAFE_INLINE_IMAGE_TYPES.has(mediaType) || SAFE_INLINE_TEXT_TYPES.has(mediaType)) {
    return {
      disposition: 'inline',
      csp: "default-src 'none'; sandbox",
    };
  }

  return {
    disposition: 'attachment',
    csp: "default-src 'none'; sandbox",
  };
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
