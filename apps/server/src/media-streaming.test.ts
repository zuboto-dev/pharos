import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPORT_CSP_META } from '@pharos/schema';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startServer(authToken?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-media-'));
  const store = new PharosStore(dir);
  const srv = createPharosHttpServer({
    store,
    ...(authToken ? { authToken, authScope: 'all' as const } : {}),
  });
  const bound = await srv.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await srv.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, baseUrl: bound.url };
}

describe('Video & audio binary upload + HTTP 206 byte-range streaming', () => {
  it('streams binary PUT uploads, auto-upgrades fileType to video, and serves HTTP 206 Range + HEAD responses', async () => {
    const { store, baseUrl } = await startServer('secret-media-token');
    store.upsertProgress({
      project: { id: 'prj_vid', name: 'Video Lab', summary: 'Streaming test' },
    });
    const meta = store.attachFile({
      id: 'file_clip_1',
      projectId: 'prj_vid',
      name: 'demo-clip.mp4',
      topic: 'Videos',
      fileType: 'document',
      summary: 'Test MP4 clip',
    });
    expect(meta.hasContent).toBe(false);

    const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
    const authHeaders = { Authorization: 'Bearer secret-media-token' };

    // Unauthenticated PUT is rejected
    const unauth = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4' },
      body: payload,
    });
    expect(unauth.status).toBe(401);

    // Authenticated binary PUT streams bytes and upgrades fileType to video
    const putRes = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'video/mp4' },
      body: payload,
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      file: { hasContent: boolean; fileType: string; mimeType: string; sizeLabel: string };
      contentUrl: string;
    };
    expect(putJson.file.hasContent).toBe(true);
    expect(putJson.file.fileType).toBe('video');
    expect(putJson.file.mimeType).toBe('video/mp4');
    expect(putJson.contentUrl).toBe('/api/files/file_clip_1/content');

    // HEAD returns Accept-Ranges: bytes and exact Content-Length with no body
    const headRes = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      method: 'HEAD',
      headers: authHeaders,
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    expect(headRes.headers.get('content-type')).toBe('video/mp4');
    expect(headRes.headers.get('content-length')).toBe(String(payload.byteLength));

    // Range bytes=0-9 -> 206 Partial Content
    const r1 = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      headers: { ...authHeaders, Range: 'bytes=0-9' },
    });
    expect(r1.status).toBe(206);
    expect(r1.headers.get('accept-ranges')).toBe('bytes');
    expect(r1.headers.get('content-range')).toBe(`bytes 0-9/${payload.byteLength}`);
    expect(r1.headers.get('content-length')).toBe('10');
    expect(await r1.text()).toBe('0123456789');

    // Open-ended range bytes=52- -> 206 Partial Content
    const r2 = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      headers: { ...authHeaders, Range: 'bytes=52-' },
    });
    expect(r2.status).toBe(206);
    expect(r2.headers.get('content-range')).toBe(`bytes 52-${payload.byteLength - 1}/${payload.byteLength}`);
    expect(await r2.text()).toBe('qrstuvwxyz');

    // Suffix range bytes=-6 -> last 6 bytes
    const r3 = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      headers: { ...authHeaders, Range: 'bytes=-6' },
    });
    expect(r3.status).toBe(206);
    expect(await r3.text()).toBe('uvwxyz');

    // Out-of-bounds range -> 416 Range Not Satisfiable
    const r4 = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      headers: { ...authHeaders, Range: 'bytes=9999-' },
    });
    expect(r4.status).toBe(416);
    expect(r4.headers.get('content-range')).toBe(`bytes */${payload.byteLength}`);

    // Empty upload rejected cleanly with 400
    const emptyPut = await fetch(`${baseUrl}/api/files/file_clip_1/content`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'video/mp4' },
      body: Buffer.alloc(0),
    });
    expect(emptyPut.status).toBe(400);
  });

  it('serves files with Unicode filenames (em-dash, ×, non-ASCII) using RFC 5987 Content-Disposition', async () => {
    const { store, baseUrl } = await startServer('secret-media-token');
    const authHeaders = { Authorization: 'Bearer secret-media-token' };
    store.upsertProgress({
      project: { id: 'prj_media', name: 'Media Lab', summary: 'Unicode filename test' },
    });
    const unicodeName = 'Attention Short v2 (9×16) — 최종.mp4';
    store.attachFile({
      id: 'file_clip_unicode',
      projectId: 'prj_media',
      name: unicodeName,
      topic: 'Videos',
      locationType: 'attached',
      location: 'local-upload',
      summary: 'Unicode filename test.',
    });

    const bytes = Buffer.from('0123456789abcdef', 'utf8');
    const putRes = await fetch(`${baseUrl}/api/files/file_clip_unicode/content`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'video/mp4' },
      body: bytes,
    });
    expect(putRes.status).toBe(200);

    const headRes = await fetch(`${baseUrl}/api/files/file_clip_unicode/content`, {
      method: 'HEAD',
      headers: authHeaders,
    });
    expect(headRes.status).toBe(200);
    const cd = headRes.headers.get('content-disposition') ?? '';
    expect(cd).toContain('inline; filename="Attention Short v2 (9_16) _ _.mp4"');
    expect(cd).toContain("filename*=UTF-8''");

    const rangeRes = await fetch(`${baseUrl}/api/files/file_clip_unicode/content`, {
      headers: { ...authHeaders, Range: 'bytes=0-3' },
    });
    expect(rangeRes.status).toBe(206);
    expect(await rangeRes.text()).toBe('0123');
  });

  it('allows same-origin media-src in REPORT_CSP_META while preserving default-src none', () => {
    expect(REPORT_CSP_META).toContain("default-src 'none'");
    expect(REPORT_CSP_META).toContain("media-src 'self' data: blob:");
    expect(REPORT_CSP_META).toContain("img-src 'self' data: blob:");
  });
});
