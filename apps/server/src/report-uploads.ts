import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { MAX_REPORT_HTML_BYTES } from '@pharos/schema';
import {
  PharosStoreError,
  type DocumentTargetPrecondition,
  type MaybePromise,
} from './store-interface.js';

export const REPORT_UPLOAD_GRANT_TTL_SEC = 5 * 60;
export const REPORT_UPLOAD_RECEIVING_TTL_SEC = 5 * 60;
export const REPORT_UPLOAD_READY_TTL_SEC = 10 * 60;
export const REPORT_UPLOAD_PUBLISHING_TTL_SEC = 5 * 60;
export const REPORT_UPLOAD_RECEIPT_TTL_SEC = 5 * 60;
export const MAX_REPORT_UPLOAD_BYTES = MAX_REPORT_HTML_BYTES;
export const MAX_PENDING_REPORT_UPLOADS = 32;
export const MAX_CONCURRENT_REPORT_RECEIVES = 8;
export const MAX_TOTAL_STAGED_REPORT_BYTES = 32 * 1024 * 1024;
export const MAX_REPORT_UPLOAD_RECEIPTS = 128;

const REPORT_UPLOAD_ID_RE = /^ru_[A-Za-z0-9_-]{8,48}$/;
const REPORT_UPLOAD_TOKEN_RE = /^(\d{9,12})\.([A-Za-z0-9_-]{12,64})\.([A-Za-z0-9_-]{32,64})$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const INSTANCE_DIR_RE = /^inst-(\d+)-[a-f0-9]{8,}$/;

export type ReportUploadState =
  | 'prepared'
  | 'receiving'
  | 'ready'
  | 'publishing'
  | 'committed';

export interface PrepareReportUploadInput {
  projectId: string;
  documentId?: string;
  byteLength: number;
  sha256: string;
  precondition: DocumentTargetPrecondition;
}

export interface PreparedReportUpload {
  uploadId: string;
  documentId: string;
  token: string;
  uploadExpiresAt: string;
  byteLength: number;
  sha256: string;
  maxBytes: number;
}

export interface BeginReportUploadInput {
  uploadId: string;
  token: string;
  contentType?: string;
  contentLength?: number;
}

export interface ReportUploadLease {
  uploadId: string;
  projectId: string;
  documentId: string;
  byteLength: number;
  sha256: string;
}

export interface CompletedReportUpload {
  uploadId: string;
  byteLength: number;
  sha256: string;
  readyExpiresAt: string;
}

export interface ClaimReportUploadInput {
  uploadId: string;
  projectId: string;
  documentId?: string;
  requestFingerprint: string;
}

export type ClaimedReportUploadResult =
  | {
      kind: 'claimed';
      uploadId: string;
      projectId: string;
      documentId: string;
      html: string;
      byteLength: number;
      sha256: string;
      precondition: DocumentTargetPrecondition;
    }
  | {
      kind: 'receipt';
      response: Record<string, unknown>;
    };

export interface ReportUploadReceiptInput {
  requestFingerprint: string;
  response: Record<string, unknown>;
}

/**
 * Storage-agnostic ephemeral staging boundary for large report HTML uploads.
 * Single-node self-hosted deployments use `LocalReportUploadStore`; distributed
 * cloud deployments can provide a shared state + object-storage implementation
 * without changing MCP or HTTP handlers.
 */
export interface ReportUploadStore {
  prepare(input: PrepareReportUploadInput): MaybePromise<PreparedReportUpload>;
  verifyAndBeginUpload(input: BeginReportUploadInput): MaybePromise<ReportUploadLease>;
  completeUpload(lease: ReportUploadLease, rawBytes: Buffer): MaybePromise<CompletedReportUpload>;
  abortUpload(lease: ReportUploadLease): MaybePromise<void>;
  claimForPublish(input: ClaimReportUploadInput): MaybePromise<ClaimedReportUploadResult>;
  releaseAfterRecoverableFailure(uploadId: string): MaybePromise<void>;
  finishPublish(uploadId: string, receipt: ReportUploadReceiptInput): MaybePromise<void>;
  discard(uploadId: string): MaybePromise<void>;
  revokeForProject(projectId: string): MaybePromise<void>;
  revokeForDocument(documentId: string): MaybePromise<void>;
  close(): MaybePromise<void>;
}

export interface LocalReportUploadStoreOptions {
  /** Private directory for temporary staged HTML files; falls back to an isolated temp dir. */
  stagingDir?: string;
  /** Optional auth token or cluster secret mixed into the domain-separated HMAC signing key. */
  signingSecret?: string;
  grantTtlSec?: number;
  readyTtlSec?: number;
  receiptTtlSec?: number;
  maxBytes?: number;
  maxPendingUploads?: number;
  maxConcurrentReceives?: number;
  maxTotalStagedBytes?: number;
  maxReceipts?: number;
  /** Injectable clock for deterministic unit tests (epoch ms). */
  nowMs?: () => number;
}

interface ActiveUploadRecord {
  uploadId: string;
  projectId: string;
  documentId: string;
  byteLength: number;
  sha256: string;
  nonce: string;
  grantExpSec: number;
  receivingExpSec: number | null;
  readyExpSec: number | null;
  publishingExpSec: number | null;
  state: Exclude<ReportUploadState, 'committed'>;
  precondition: DocumentTargetPrecondition;
  stagedFilePath: string | null;
}

interface CompletedReceiptRecord {
  uploadId: string;
  projectId: string;
  documentId: string;
  requestFingerprint: string;
  response: Record<string, unknown>;
  expSec: number;
}

function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    unlinkSync(filePath);
  } catch {
    // Ignore missing or already-removed temp file
  }
}

const ALLOWED_REPORT_UPLOAD_MEDIA_TYPES = new Set([
  'text/html',
  'application/octet-stream',
  'text/plain',
]);

function isAllowedReportUploadContentType(rawHeader: string | undefined): boolean {
  if (!rawHeader || !rawHeader.trim()) return true;
  const mediaType = rawHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  return ALLOWED_REPORT_UPLOAD_MEDIA_TYPES.has(mediaType);
}

function decodeStrictUtf8(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new PharosStoreError('Uploaded report HTML must be valid UTF-8.', 400);
  }
}

export function computeSha256Hex(bytes: Buffer | string): string {
  return typeof bytes === 'string'
    ? createHash('sha256').update(bytes, 'utf8').digest('hex')
    : createHash('sha256').update(bytes).digest('hex');
}

/**
 * Streams raw bytes from an HTTP request while enforcing strict byte limits before
 * buffering excess data into memory.
 */
export async function readReportUploadStream(
  stream: Readable,
  opts: { expectedByteLength: number; maxBytes?: number },
): Promise<Buffer> {
  const maxBytes = Math.min(opts.expectedByteLength, opts.maxBytes ?? MAX_REPORT_UPLOAD_BYTES);
  const chunks: Buffer[] = [];
  let total = 0;

  return new Promise<Buffer>((resolveStream, rejectStream) => {
    let settled = false;
    let ended = false;
    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.removeListener('aborted', onAborted);
      stream.removeListener('close', onClose);
    };
    const succeed = (buf: Buffer) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveStream(buf);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectStream(err);
    };
    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      total += buf.length;
      if (total > maxBytes) {
        const limit = opts.maxBytes ?? MAX_REPORT_UPLOAD_BYTES;
        const msg =
          total > limit
            ? `Report HTML exceeds the ${limit.toLocaleString('en-US')}-byte limit.`
            : `Uploaded HTML exceeds the declared byteLength (${opts.expectedByteLength} bytes).`;
        fail(new PharosStoreError(msg, 413));
        stream.resume();
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      ended = true;
      succeed(Buffer.concat(chunks, total));
    };
    const onError = (err: Error) => {
      fail(new PharosStoreError(`Upload stream failed: ${err.message}`, 400));
    };
    const onAborted = () => {
      fail(new PharosStoreError('Upload stream aborted before completion.', 400));
    };
    const onClose = () => {
      if (!ended) {
        fail(new PharosStoreError('Upload stream closed before completion.', 400));
      }
    };

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.on('aborted', onAborted);
    stream.on('close', onClose);

    // Handle streams that already terminated while async lease setup was in flight.
    if (stream.errored) {
      fail(new PharosStoreError(`Upload stream failed: ${stream.errored.message}`, 400));
      return;
    }
    if (stream.readableAborted || (stream.destroyed && !stream.readableEnded)) {
      fail(new PharosStoreError('Upload stream closed before completion.', 400));
      return;
    }
    if (stream.readableEnded) {
      onEnd();
    }
  });
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means the process exists under another UID; only ESRCH means it is gone.
    return code === 'EPERM';
  }
}

export class LocalReportUploadStore implements ReportUploadStore {
  private readonly stagingDir: string;
  private readonly signingKey: Buffer;
  private readonly grantTtlSec: number;
  private readonly receivingTtlSec: number;
  private readonly readyTtlSec: number;
  private readonly publishingTtlSec: number;
  private readonly receiptTtlSec: number;
  private readonly maxBytes: number;
  private readonly maxPendingUploads: number;
  private readonly maxConcurrentReceives: number;
  private readonly maxTotalStagedBytes: number;
  private readonly maxReceipts: number;
  private readonly nowMs: () => number;

  private readonly active = new Map<string, ActiveUploadRecord>();
  private readonly receipts = new Map<string, CompletedReceiptRecord>();
  private reservedBytes = 0;
  private activeReceives = 0;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: LocalReportUploadStoreOptions = {}) {
    this.grantTtlSec = options.grantTtlSec ?? REPORT_UPLOAD_GRANT_TTL_SEC;
    this.receivingTtlSec = REPORT_UPLOAD_RECEIVING_TTL_SEC;
    this.readyTtlSec = options.readyTtlSec ?? REPORT_UPLOAD_READY_TTL_SEC;
    this.publishingTtlSec = REPORT_UPLOAD_PUBLISHING_TTL_SEC;
    this.receiptTtlSec = options.receiptTtlSec ?? REPORT_UPLOAD_RECEIPT_TTL_SEC;
    this.maxBytes = options.maxBytes ?? MAX_REPORT_UPLOAD_BYTES;
    this.maxPendingUploads = options.maxPendingUploads ?? MAX_PENDING_REPORT_UPLOADS;
    this.maxConcurrentReceives = options.maxConcurrentReceives ?? MAX_CONCURRENT_REPORT_RECEIVES;
    this.maxTotalStagedBytes = options.maxTotalStagedBytes ?? MAX_TOTAL_STAGED_REPORT_BYTES;
    this.maxReceipts = options.maxReceipts ?? MAX_REPORT_UPLOAD_RECEIPTS;
    this.nowMs = options.nowMs ?? (() => Date.now());

    this.signingKey = createHmac('sha256', randomBytes(32))
      .update(options.signingSecret?.trim() || 'pharos-local')
      .update('pharos-report-upload-v1')
      .digest();

    if (options.stagingDir) {
      mkdirSync(options.stagingDir, { recursive: true, mode: 0o700 });
      this.sweepAbandonedInstanceDirs(options.stagingDir);
      // Isolate every server instance in its own subdir so starting a second server
      // never deletes another live server's active staged uploads.
      this.stagingDir = join(
        options.stagingDir,
        `inst-${process.pid}-${randomBytes(4).toString('hex')}`,
      );
      mkdirSync(this.stagingDir, { recursive: true, mode: 0o700 });
    } else {
      this.stagingDir = mkdtempSync(join(tmpdir(), 'pharos-report-uploads-'));
    }

    this.cleanupTimer = setInterval(() => {
      this.pruneExpired();
    }, 60_000);
    this.cleanupTimer.unref();
  }

  private nowSec(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  private sweepAbandonedInstanceDirs(baseDir: string): void {
    const staleCutoffMs = this.nowMs() - (Math.max(this.grantTtlSec, this.readyTtlSec) + 300) * 1000;
    try {
      const entries = readdirSync(baseDir);
      for (const name of entries) {
        const full = join(baseDir, name);
        try {
          const st = statSync(full);
          if (st.isFile() && name.startsWith('ru_') && st.mtimeMs < staleCutoffMs) {
            unlinkSync(full);
            continue;
          }
          const dirMatch = INSTANCE_DIR_RE.exec(name);
          if (!dirMatch || !st.isDirectory()) continue;
          const ownerPid = Number(dirMatch[1]);
          const deadOwner = !isProcessAlive(ownerPid);
          const staleDir = st.mtimeMs < staleCutoffMs;
          if (deadOwner || staleDir) {
            rmSync(full, { recursive: true, force: true });
          }
        } catch {
          // Ignore best-effort startup cleanup errors
        }
      }
    } catch {
      // Ignore missing or unreadable staging directory
    }
  }

  private signTokenPayload(
    uploadId: string,
    projectId: string,
    documentId: string,
    byteLength: number,
    sha256: string,
    expSec: number,
    nonce: string,
  ): string {
    const payload = `r1:PUT:${uploadId}:${projectId}:${documentId}:${byteLength}:${sha256}:${expSec}:${nonce}`;
    return createHmac('sha256', this.signingKey).update(payload).digest('base64url');
  }

  private removeActiveRecord(uploadId: string): void {
    const rec = this.active.get(uploadId);
    if (!rec) return;
    this.active.delete(uploadId);
    this.reservedBytes = Math.max(0, this.reservedBytes - rec.byteLength);
    if (rec.state === 'receiving') {
      this.activeReceives = Math.max(0, this.activeReceives - 1);
    }
    safeUnlink(rec.stagedFilePath);
  }

  pruneExpired(): void {
    const now = this.nowSec();
    for (const [id, rec] of this.active.entries()) {
      if (rec.state === 'prepared' && rec.grantExpSec <= now) {
        this.removeActiveRecord(id);
      } else if (rec.state === 'receiving' && rec.receivingExpSec !== null && rec.receivingExpSec <= now) {
        this.removeActiveRecord(id);
      } else if (rec.state === 'ready' && rec.readyExpSec !== null && rec.readyExpSec <= now) {
        this.removeActiveRecord(id);
      } else if (
        rec.state === 'publishing' &&
        rec.publishingExpSec !== null &&
        rec.publishingExpSec <= now
      ) {
        this.removeActiveRecord(id);
      }
    }
    for (const [id, receipt] of this.receipts.entries()) {
      if (receipt.expSec <= now) {
        this.receipts.delete(id);
      }
    }
  }

  prepare(input: PrepareReportUploadInput): PreparedReportUpload {
    this.pruneExpired();

    const sha256 = input.sha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(sha256)) {
      throw new PharosStoreError('sha256 must be a 64-character hex SHA-256 digest.', 400);
    }
    if (
      !Number.isInteger(input.byteLength) ||
      input.byteLength <= 0 ||
      input.byteLength > this.maxBytes
    ) {
      throw new PharosStoreError(
        `byteLength must be an integer between 1 and ${this.maxBytes.toLocaleString('en-US')} bytes.`,
        400,
      );
    }
    if (this.active.size >= this.maxPendingUploads) {
      throw new PharosStoreError(
        'Too many staged HTML uploads are active right now; retry publish_document shortly.',
        429,
      );
    }
    if (this.reservedBytes + input.byteLength > this.maxTotalStagedBytes) {
      throw new PharosStoreError(
        'Staged HTML upload capacity is temporarily full; retry publish_document shortly.',
        429,
      );
    }

    const now = this.nowSec();
    const expSec = now + this.grantTtlSec;
    const uploadId = `ru_${randomBytes(12).toString('base64url')}`;
    const documentId = input.documentId?.trim() || `doc_${randomBytes(6).toString('hex')}`;
    const nonce = randomBytes(12).toString('base64url');
    const sig = this.signTokenPayload(
      uploadId,
      input.projectId,
      documentId,
      input.byteLength,
      sha256,
      expSec,
      nonce,
    );

    this.active.set(uploadId, {
      uploadId,
      projectId: input.projectId,
      documentId,
      byteLength: input.byteLength,
      sha256,
      nonce,
      grantExpSec: expSec,
      receivingExpSec: null,
      readyExpSec: null,
      publishingExpSec: null,
      state: 'prepared',
      precondition: { ...input.precondition },
      stagedFilePath: null,
    });
    this.reservedBytes += input.byteLength;

    return {
      uploadId,
      documentId,
      token: `${expSec}.${nonce}.${sig}`,
      uploadExpiresAt: new Date(expSec * 1000).toISOString(),
      byteLength: input.byteLength,
      sha256,
      maxBytes: this.maxBytes,
    };
  }

  verifyAndBeginUpload(input: BeginReportUploadInput): ReportUploadLease {
    this.pruneExpired();

    if (!REPORT_UPLOAD_ID_RE.test(input.uploadId)) {
      throw new PharosStoreError('Unauthorized', 401);
    }
    const match = REPORT_UPLOAD_TOKEN_RE.exec(input.token.trim());
    if (!match) {
      throw new PharosStoreError('Unauthorized', 401);
    }
    const expSec = Number(match[1]);
    const nonce = match[2]!;
    const providedSig = match[3]!;
    const now = this.nowSec();

    const rec = this.active.get(input.uploadId);
    if (!rec || rec.state !== 'prepared') {
      throw new PharosStoreError('Unauthorized', 401);
    }
    if (
      !Number.isSafeInteger(expSec) ||
      expSec <= now ||
      expSec > now + this.grantTtlSec + 60 ||
      rec.grantExpSec !== expSec ||
      rec.nonce !== nonce
    ) {
      if (rec.grantExpSec <= now) this.removeActiveRecord(rec.uploadId);
      throw new PharosStoreError('Unauthorized', 401);
    }

    const expectedSig = this.signTokenPayload(
      rec.uploadId,
      rec.projectId,
      rec.documentId,
      rec.byteLength,
      rec.sha256,
      expSec,
      nonce,
    );
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new PharosStoreError('Unauthorized', 401);
    }

    if (this.activeReceives >= this.maxConcurrentReceives) {
      throw new PharosStoreError('Too many concurrent HTML uploads; retry shortly.', 429);
    }

    if (!isAllowedReportUploadContentType(input.contentType)) {
      throw new PharosStoreError(
        'Unsupported Media Type: send Content-Type: text/html; charset=utf-8 (or application/octet-stream) when uploading report HTML.',
        415,
      );
    }

    // Consume grant synchronously BEFORE any async stream reads so concurrent replays fail immediately.
    rec.state = 'receiving';
    rec.receivingExpSec = now + this.receivingTtlSec;
    this.activeReceives += 1;

    if (input.contentLength !== undefined) {
      if (!Number.isInteger(input.contentLength) || input.contentLength <= 0) {
        this.removeActiveRecord(rec.uploadId);
        throw new PharosStoreError('Invalid Content-Length header.', 400);
      }
      if (input.contentLength > this.maxBytes) {
        this.removeActiveRecord(rec.uploadId);
        throw new PharosStoreError(
          `Report HTML exceeds the ${this.maxBytes.toLocaleString('en-US')}-byte limit.`,
          413,
        );
      }
      if (input.contentLength !== rec.byteLength) {
        this.removeActiveRecord(rec.uploadId);
        throw new PharosStoreError(
          `Content-Length (${input.contentLength}) does not match prepared byteLength (${rec.byteLength}).`,
          400,
        );
      }
    }

    return {
      uploadId: rec.uploadId,
      projectId: rec.projectId,
      documentId: rec.documentId,
      byteLength: rec.byteLength,
      sha256: rec.sha256,
    };
  }

  completeUpload(lease: ReportUploadLease, rawBytes: Buffer): CompletedReportUpload {
    const rec = this.active.get(lease.uploadId);
    if (!rec || rec.state !== 'receiving') {
      throw new PharosStoreError('Staged HTML upload lease is no longer active.', 409);
    }

    try {
      if (rawBytes.length !== rec.byteLength) {
        throw new PharosStoreError(
          `Uploaded HTML byte length (${rawBytes.length}) does not match prepared byteLength (${rec.byteLength}).`,
          400,
        );
      }
      const actualSha = computeSha256Hex(rawBytes);
      if (actualSha !== rec.sha256) {
        throw new PharosStoreError(
          'Uploaded HTML SHA-256 digest does not match the digest declared during prepareHtmlUpload.',
          400,
        );
      }
      // Enforce strict valid UTF-8 before committing bytes to staging
      decodeStrictUtf8(rawBytes);

      mkdirSync(this.stagingDir, { recursive: true, mode: 0o700 });
      const finalPath = join(this.stagingDir, `${rec.uploadId}.html`);
      const tmpPath = join(this.stagingDir, `${rec.uploadId}.${randomBytes(4).toString('hex')}.tmp`);
      try {
        writeFileSync(tmpPath, rawBytes, { mode: 0o600 });
        renameSync(tmpPath, finalPath);
      } catch (err) {
        safeUnlink(tmpPath);
        throw err;
      }

      const readyExpSec = this.nowSec() + this.readyTtlSec;
      rec.stagedFilePath = finalPath;
      rec.receivingExpSec = null;
      rec.readyExpSec = readyExpSec;
      rec.state = 'ready';
      this.activeReceives = Math.max(0, this.activeReceives - 1);

      return {
        uploadId: rec.uploadId,
        byteLength: rec.byteLength,
        sha256: rec.sha256,
        readyExpiresAt: new Date(readyExpSec * 1000).toISOString(),
      };
    } catch (err) {
      this.removeActiveRecord(rec.uploadId);
      throw err;
    }
  }

  abortUpload(lease: ReportUploadLease): void {
    const rec = this.active.get(lease.uploadId);
    if (!rec || rec.state !== 'receiving') return;
    this.removeActiveRecord(rec.uploadId);
  }

  claimForPublish(input: ClaimReportUploadInput): ClaimedReportUploadResult {
    this.pruneExpired();

    const cachedReceipt = this.receipts.get(input.uploadId);
    if (cachedReceipt) {
      if (
        cachedReceipt.projectId !== input.projectId ||
        (input.documentId && cachedReceipt.documentId !== input.documentId) ||
        cachedReceipt.requestFingerprint !== input.requestFingerprint
      ) {
        throw new PharosStoreError(
          'Staged HTML upload was already finalized with different parameters; prepare a new upload to publish changes.',
          409,
        );
      }
      return { kind: 'receipt', response: cachedReceipt.response };
    }

    const rec = this.active.get(input.uploadId);
    if (!rec) {
      throw new PharosStoreError(
        'Staged HTML upload not found or expired; call publish_document with prepareHtmlUpload to start a new upload.',
        404,
      );
    }
    if (rec.projectId !== input.projectId) {
      throw new PharosStoreError(
        'Staged HTML upload belongs to a different project.',
        403,
      );
    }
    if (input.documentId && input.documentId !== rec.documentId) {
      throw new PharosStoreError(
        `Staged HTML upload is bound to document "${rec.documentId}" and cannot publish to "${input.documentId}".`,
        409,
      );
    }
    if (rec.state === 'prepared' || rec.state === 'receiving') {
      throw new PharosStoreError(
        'Staged HTML upload has not completed yet; HTTP PUT the report file to htmlUploadUrl before finalizing.',
        409,
      );
    }
    if (rec.state === 'publishing') {
      throw new PharosStoreError(
        'Staged HTML upload is currently being finalized by another request.',
        409,
      );
    }
    if (!rec.stagedFilePath || !existsSync(rec.stagedFilePath)) {
      this.removeActiveRecord(rec.uploadId);
      throw new PharosStoreError(
        'Staged HTML upload payload is no longer available; prepare a new upload.',
        404,
      );
    }

    // Synchronous state claim before reading/publishing
    rec.state = 'publishing';
    rec.publishingExpSec = this.nowSec() + this.publishingTtlSec;

    let rawBytes: Buffer;
    try {
      rawBytes = readFileSync(rec.stagedFilePath);
    } catch {
      this.removeActiveRecord(rec.uploadId);
      throw new PharosStoreError('Failed to read staged HTML payload; prepare a new upload.', 500);
    }

    if (rawBytes.length !== rec.byteLength || computeSha256Hex(rawBytes) !== rec.sha256) {
      this.removeActiveRecord(rec.uploadId);
      throw new PharosStoreError('Staged HTML integrity verification failed; prepare a new upload.', 500);
    }

    let html: string;
    try {
      html = decodeStrictUtf8(rawBytes);
    } catch (err) {
      this.removeActiveRecord(rec.uploadId);
      throw err;
    }

    return {
      kind: 'claimed',
      uploadId: rec.uploadId,
      projectId: rec.projectId,
      documentId: rec.documentId,
      html,
      byteLength: rec.byteLength,
      sha256: rec.sha256,
      precondition: { ...rec.precondition },
    };
  }

  releaseAfterRecoverableFailure(uploadId: string): void {
    const rec = this.active.get(uploadId);
    if (!rec || rec.state !== 'publishing') return;
    if (rec.readyExpSec !== null && rec.readyExpSec <= this.nowSec()) {
      this.removeActiveRecord(uploadId);
      return;
    }
    rec.publishingExpSec = null;
    rec.state = 'ready';
  }

  finishPublish(uploadId: string, receipt: ReportUploadReceiptInput): void {
    const rec = this.active.get(uploadId);
    if (!rec) return;
    const { projectId, documentId } = rec;
    this.removeActiveRecord(uploadId);

    this.pruneExpired();
    if (this.receipts.size >= this.maxReceipts) {
      const oldestKey = this.receipts.keys().next().value;
      if (oldestKey !== undefined) this.receipts.delete(oldestKey);
    }
    this.receipts.set(uploadId, {
      uploadId,
      projectId,
      documentId,
      requestFingerprint: receipt.requestFingerprint,
      response: receipt.response,
      expSec: this.nowSec() + this.receiptTtlSec,
    });
  }

  discard(uploadId: string): void {
    this.removeActiveRecord(uploadId);
  }

  revokeForProject(projectId: string): void {
    for (const [id, rec] of this.active.entries()) {
      if (rec.projectId === projectId) this.removeActiveRecord(id);
    }
    for (const [id, receipt] of this.receipts.entries()) {
      if (receipt.projectId === projectId) this.receipts.delete(id);
    }
  }

  revokeForDocument(documentId: string): void {
    for (const [id, rec] of this.active.entries()) {
      if (rec.documentId === documentId) this.removeActiveRecord(id);
    }
    for (const [id, receipt] of this.receipts.entries()) {
      if (receipt.documentId === documentId) this.receipts.delete(id);
    }
  }

  close(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const id of [...this.active.keys()]) {
      this.removeActiveRecord(id);
    }
    this.receipts.clear();
    try {
      rmSync(this.stagingDir, { recursive: true, force: true });
    } catch {
      // Ignore temp dir cleanup error
    }
  }
}
