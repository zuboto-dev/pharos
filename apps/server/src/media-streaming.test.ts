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

  it('signs same-project media/image/vtt URLs for opaque sandboxed reports, isolates cross-project & non-media files, and serves .vtt inline with CORS', async () => {
    const { store, baseUrl } = await startServer('secret-media-token');
    const authHeaders = { Authorization: 'Bearer secret-media-token' };

    store.upsertProgress({
      project: { id: 'prj_a', name: 'Project Alpha', summary: 'Primary project' },
    });
    store.upsertProgress({
      project: { id: 'prj_b', name: 'Project Beta', summary: 'Other project' },
    });

    // Attach video, poster, WebVTT subtitles, narration audio, SVG (active!), and cross-project video
    store.attachFile({
      id: 'file_a_video',
      projectId: 'prj_a',
      name: 'demo.mp4',
      topic: 'Videos',
      fileType: 'video',
      contentBase64: Buffer.from('MP4-BYTES-0123456789').toString('base64'),
      summary: 'Walkthrough clip',
    });
    store.attachFile({
      id: 'file_a_poster',
      projectId: 'prj_a',
      name: 'poster.png',
      topic: 'Videos',
      fileType: 'image',
      contentBase64: Buffer.from('PNG-BYTES').toString('base64'),
      summary: 'Poster image',
    });
    store.attachFile({
      id: 'file_a_subs',
      projectId: 'prj_a',
      name: 'captions.vtt',
      topic: 'Videos',
      fileType: 'document',
      contentText: 'WEBVTT\n\n00:00.000 --> 00:05.000\nWelcome to Pharos.\n',
      summary: 'English subtitles',
    });
    store.attachFile({
      id: 'file_a_audio',
      projectId: 'prj_a',
      name: 'narration.mp3',
      topic: 'Videos',
      fileType: 'audio',
      contentBase64: Buffer.from('MP3-NARRATION-BYTES').toString('base64'),
      summary: 'Narration audio',
    });
    store.attachFile({
      id: 'file_a_svg',
      projectId: 'prj_a',
      name: 'active.svg',
      topic: 'Videos',
      fileType: 'image',
      contentText: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      summary: 'Active SVG should never get signed grant',
    });
    store.attachFile({
      id: 'file_b_secret',
      projectId: 'prj_b',
      name: 'secret.mp4',
      topic: 'Videos',
      fileType: 'video',
      contentBase64: Buffer.from('SECRET-PROJECT-B-VIDEO').toString('base64'),
      summary: 'Another project video',
    });

    const motionSpec = {
      title: 'Executive Motion Brief',
      audioFileId: 'file_a_audio',
      posterFileId: 'file_a_poster',
      scenes: [
        { label: 'Overview', headline: 'Zero-relaxation sandboxed media works cleanly', durationSec: 5 },
        { label: 'Evidence', headline: 'Subtitles and byte ranges stay authenticated', durationSec: 5 },
      ],
    };

    const pub = store.publishDocument({
      id: 'doc_media_signed',
      projectId: 'prj_a',
      folder: 'Videos',
      title: 'Signed Video & Motion Report',
      kind: 'brief',
      summary: 'Verifies signed media grants, VTT captions, and motion briefs inside sandboxed reports.',
      takeaway: 'Sandboxed reports play authenticated video, audio, posters, and VTT subtitles safely.',
      html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Signed Video &amp; <code> Motion Report</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Signed Video &amp; Motion Report</h1>
  <p class="lead">Plays authenticated video, WebVTT subtitles, and kinetic motion briefs.</p>
  <svg width="16" height="16"><title/></svg>
  <title.custom-el>non-rcdata custom element</title.custom-el>
  <figure class="video-brief">
    <video controls playsinline poster="/api/files/file_a_poster/content">
      <source src="/api/files/file_a_video/content?v=2&amp;mode=hd#t=2" type="video/mp4" />
      <script>const NESTED_TRAP = "</video><video controls><track src='/nested.vtt'></video>";</script>
      <track kind="subtitles" srclang="en" label="English" src="/api/files/file_a_subs/content" default />
    </video>
    <figcaption>Recorded clip with captions</figcaption>
  </figure>
  <figure data-pharos-motion="brief">
    <script type="application/json">${JSON.stringify(motionSpec)}</script>
  </figure>
  <svg width="16" height="16"><title>Trailing SVG title</title></svg>
  <img src="/api/files/file_a_svg/content" alt="Active svg must not be signed" />
  <video src="/api/files/file_b_secret/content"></video>
  <template id="inert-tpl" data-base=/clips/>
    <style>.unused { color: red; }</style>
    <template><p>nested</p></template>
    <video data-inert="1"><source src="/api/files/file_a_video/content" /><track src="/api/files/file_a_subs/content" /></video>
  </template>
  <script data-base=/clips/>
    const IMPULSE_DATA = { audioSrc: "/api/files/file_a_audio/content?v=1&lang=en", other: "/api/files/file_b_secret/content" };
    const CUSTOM_TEMPLATE = "<video controls><track src='/captions.vtt'></video>";
  </script>
</main>
</body>
</html>`,
    });

    expect(pub.qualityWarnings).toEqual([]);
    // Auto-linked same-project video, poster, subtitles, audio (never Project B's file)
    expect(pub.document.sourceFileIds).toContain('file_a_video');
    expect(pub.document.sourceFileIds).toContain('file_a_poster');
    expect(pub.document.sourceFileIds).toContain('file_a_subs');
    expect(pub.document.sourceFileIds).toContain('file_a_audio');
    expect(pub.document.sourceFileIds).not.toContain('file_b_secret');

    // Fetch /reports/:docId authenticated
    const repRes = await fetch(`${baseUrl}/reports/doc_media_signed`, { headers: authHeaders });
    expect(repRes.status).toBe(200);
    const cspHeader = repRes.headers.get('content-security-policy') ?? '';
    expect(cspHeader).toContain(`media-src 'self' ${baseUrl} data: blob:;`);
    expect(cspHeader).toContain(`img-src 'self' ${baseUrl} data: blob:;`);
    expect(cspHeader).toContain('sandbox allow-scripts;');
    expect(cspHeader).not.toContain('allow-same-origin');
    expect(cspHeader).not.toContain('connect-src');

    const html = await repRes.text();
    expect(html).toContain(`media-src 'self' ${baseUrl} data: blob:;`);
    expect(html).toContain('data-pharos-motion-compiled="1"');
    expect(html).toContain('crossorigin="anonymous"');
    // Custom script strings containing </video> or <video><track> (even nested inside <video>) must stay valid JS
    expect(html).toContain(`const CUSTOM_TEMPLATE = "<video controls><track src='/captions.vtt'></video>";`);
    expect(html).toContain(`const NESTED_TRAP = "</video><video controls><track src='/nested.vtt'></video>";`);
    // Inert <template> containing <style> + nested <template> + <video><track> must stay completely untouched
    expect(html).toContain(
      `<video data-inert="1"><source src="/api/files/file_a_video/content" /><track src="/api/files/file_a_subs/content" /></video>`,
    );

    // Extract signed URLs: HTML attribute preserves decoded & re-escaped &amp; query params; JS literal keeps raw &
    const videoMatch = html.match(
      /\/api\/files\/file_a_video\/content\?v=2&amp;mode=hd&amp;mt=([A-Za-z0-9._-]+)#t=2/,
    );
    const posterMatch = html.match(/\/api\/files\/file_a_poster\/content\?mt=([A-Za-z0-9._-]+)/);
    const subsMatch = html.match(/\/api\/files\/file_a_subs\/content\?mt=([A-Za-z0-9._-]+)/);
    const audioMatch = html.match(
      /audioSrc:\s*"\/api\/files\/file_a_audio\/content\?v=1&lang=en&mt=([A-Za-z0-9._-]+)"/,
    );
    expect(videoMatch).toBeTruthy();
    expect(html).not.toContain('amp%3Bmode');
    expect(posterMatch).toBeTruthy();
    expect(subsMatch).toBeTruthy();
    expect(audioMatch).toBeTruthy();

    // Active SVG & cross-project file MUST NOT receive signed tokens!
    expect(html).not.toContain('file_a_svg/content?mt=');
    expect(html).not.toContain('file_b_secret/content?mt=');

    // Unauthenticated opaque-origin fetches WITH valid ?mt= succeed with CORS & HTTP 206 Range!
    const signedVideoRange = await fetch(`${baseUrl}/api/files/file_a_video/content?mt=${videoMatch![1]}`, {
      headers: { Range: 'bytes=0-8', Origin: 'null' },
    });
    expect(signedVideoRange.status).toBe(206);
    expect(signedVideoRange.headers.get('access-control-allow-origin')).toBe('*');
    expect(signedVideoRange.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(signedVideoRange.headers.get('cache-control')).toBe('private, no-store');
    expect(await signedVideoRange.text()).toBe('MP4-BYTES');

    // Signed WebVTT served inline with text/vtt + CORS
    const signedSubs = await fetch(`${baseUrl}/api/files/file_a_subs/content?mt=${subsMatch![1]}`, {
      headers: { Origin: 'null' },
    });
    expect(signedSubs.status).toBe(200);
    expect(signedSubs.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
    expect(signedSubs.headers.get('content-disposition')).toContain('inline');
    expect(signedSubs.headers.get('access-control-allow-origin')).toBe('*');
    expect(await signedSubs.text()).toContain('WEBVTT');

    // Signed audio works unauthenticated via ?mt=
    const signedAudio = await fetch(`${baseUrl}/api/files/file_a_audio/content?mt=${audioMatch![1]}`);
    expect(signedAudio.status).toBe(200);
    expect(await signedAudio.text()).toBe('MP3-NARRATION-BYTES');

    // Security checks: wrong fileId, tampered signature, missing token, and PUT with valid ?mt= all return 401!
    const wrongFile = await fetch(`${baseUrl}/api/files/file_a_poster/content?mt=${videoMatch![1]}`);
    expect(wrongFile.status).toBe(401);
    const tampered = await fetch(`${baseUrl}/api/files/file_a_video/content?mt=${videoMatch![1]}x`);
    expect(tampered.status).toBe(401);
    const noToken = await fetch(`${baseUrl}/api/files/file_a_video/content`);
    expect(noToken.status).toBe(401);
    const putWithGrant = await fetch(`${baseUrl}/api/files/file_a_video/content?mt=${videoMatch![1]}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4' },
      body: Buffer.from('overwrite'),
    });
    expect(putWithGrant.status).toBe(401);

    // Authenticated direct fetch WITHOUT ?mt= does NOT emit wildcard CORS header
    const directAuth = await fetch(`${baseUrl}/api/files/file_a_video/content`, {
      headers: authHeaders,
    });
    expect(directAuth.status).toBe(200);
    expect(directAuth.headers.get('access-control-allow-origin')).toBeNull();

    // Malformed declarative motion brief is rejected fail-fast on publish
    expect(() =>
      store.publishDocument({
        projectId: 'prj_a',
        folder: 'Videos',
        title: 'Bad Motion',
        summary: 'Invalid motion brief test.',
        takeaway: 'Invalid motion spec should fail fast.',
        html: '<main class="page pharos-editorial"><h1>Bad</h1><figure data-pharos-motion="brief">{"scenes":[]}</figure></main>',
      }),
    ).toThrow(/Invalid declarative motion brief/i);
  });

  it('auto-links, signs, and streams Impulse pharos_embed.json narration audio, assets, and poster with 0 quality warnings', async () => {
    const { store, baseUrl } = await startServer('secret-impulse-token');
    const authHeaders = { Authorization: 'Bearer secret-impulse-token' };
    store.upsertProgress({
      project: { id: 'prj_imp', name: 'Impulse Demo', summary: 'Live Impulse embed test' },
    });
    store.attachFile({
      id: 'file_imp_narration',
      projectId: 'prj_imp',
      name: 'narration.mp3',
      topic: 'Videos',
      fileType: 'audio',
      contentBase64: Buffer.from('IMPULSE-MP3-STREAM-0123456789').toString('base64'),
      summary: 'Impulse narration MP3',
    });
    store.attachFile({
      id: 'file_imp_poster',
      projectId: 'prj_imp',
      name: 'desktop_3up.jpg',
      topic: 'Videos',
      fileType: 'image',
      contentBase64: Buffer.from('JPG-POSTER-BYTES').toString('base64'),
      summary: 'Impulse visual proof poster',
    });
    store.attachFile({
      id: 'file_imp_spotlight',
      projectId: 'prj_imp',
      name: 'ui_shot.png',
      topic: 'Videos',
      fileType: 'image',
      contentBase64: Buffer.from('PNG-SPOTLIGHT-BYTES').toString('base64'),
      summary: 'Media spotlight asset',
    });

    const { wrapImpulseEmbedAsReport } = await import('./impulse.js');
    const html = wrapImpulseEmbedAsReport(
      {
        mountId: 'imp',
        css: '.imp-wrap{margin:12px 0}.imp-frame{aspect-ratio:16/9}',
        markup:
          '<div class="imp-wrap" id="imp_wrap"><button type="button" data-imp-vp="desktop">Desktop 16:9</button><div id="imp_stage"></div><audio id="imp_audio"></audio></div>',
        script:
          '(function(){ const DATA = {"audioSrc":"./narration.mp3","assets":{"hero":"./shot.png"},"durationSec":35,"scenes":[]}; })();',
      },
      {
        title: 'Impulse v1.3 Live Walkthrough',
        lead: 'Narrated 60fps walkthrough embedded directly inside a Swiss Base Kit report.',
        posterFileId: 'file_imp_poster',
        audioFileId: 'file_imp_narration',
        assetFileIds: { hero: 'file_imp_spotlight' },
      },
    );

    const pub = store.publishDocument({
      id: 'doc_imp_live',
      projectId: 'prj_imp',
      topic: 'Videos',
      title: 'Impulse v1.3 Live Walkthrough',
      kind: 'brief',
      summary: 'Tests full Impulse embed publish and signed media serving.',
      takeaway: 'Impulse embeds auto-link and stream narration, posters, and spotlight assets inside sandboxed reports.',
      html,
    });
    expect(pub.qualityWarnings).toEqual([]);
    expect(pub.document.sourceFileIds).toEqual(
      expect.arrayContaining(['file_imp_poster', 'file_imp_narration', 'file_imp_spotlight']),
    );

    const res = await fetch(`${baseUrl}/reports/doc_imp_live`, { headers: authHeaders });
    expect(res.status).toBe(200);
    const served = await res.text();
    const audioMatch = served.match(/"audioSrc":"\/api\/files\/file_imp_narration\/content\?mt=([A-Za-z0-9._-]+)"/);
    const assetMatch = served.match(/"hero":"\/api\/files\/file_imp_spotlight\/content\?mt=([A-Za-z0-9._-]+)"/);
    const posterMatch = served.match(/data-pharos-poster="\/api\/files\/file_imp_poster\/content\?mt=([A-Za-z0-9._-]+)"/);
    expect(audioMatch).toBeTruthy();
    expect(assetMatch).toBeTruthy();
    expect(posterMatch).toBeTruthy();

    const rangeRes = await fetch(
      `${baseUrl}/api/files/file_imp_narration/content?mt=${audioMatch![1]}`,
      { headers: { Range: 'bytes=0-10', Origin: 'null' } },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await rangeRes.text()).toBe('IMPULSE-MP3');
  });

  it('surfaces a non-blocking videoSuggestion pointing to impulse-pharos-video over MCP when a long report lacks a walkthrough and clears it once embedded', async () => {
    const { store, baseUrl } = await startServer('secret-suggest-token');
    store.upsertProgress({
      project: { id: 'prj_long', name: 'Long Brief Lab', summary: 'Impulse trigger test' },
    });
    const mcpHeaders = {
      Authorization: 'Bearer secret-suggest-token',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'impulse-trigger-test', version: '1.0' },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const sid = initRes.headers.get('mcp-session-id');
    const sessionHeaders = sid ? { ...mcpHeaders, 'mcp-session-id': sid } : mcpHeaders;

    async function callPublish(id: number, args: Record<string, unknown>) {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'publish_document', arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const text = await res.text();
      const dataLine = text.split('\n').find((l) => l.startsWith('data:'));
      const rpc = JSON.parse(dataLine ? dataLine.slice(5).trim() : text);
      expect(rpc.result?.isError).not.toBe(true);
      return JSON.parse(rpc.result.content[0].text);
    }

    const para = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`).join(' ');
    const longHtml = `<!doctype html><html lang="en"><body><main class="page pharos-editorial">
      <h1>Quarterly reliability posture improved across four core services</h1>
      <p class="lead">Regional failover, queue backpressure, and cache warming cut customer-visible incidents by half.</p>
      <div class="kpis">
        <div class="kpi"><div class="val">99.96%</div><div class="lab">Availability</div></div>
        <div class="kpi"><div class="val">4</div><div class="lab">Core services</div></div>
      </div>
      <section class="sec" data-section="Regional failover behavior"><h2>1. Regional failover behavior</h2><p>${para('region', 120)}</p><p>${para('failover', 120)}</p></section>
      <section class="sec" data-section="Queue backpressure limits"><h2>2. Queue backpressure limits</h2><p>${para('queue', 120)}</p><p>${para('limit', 120)}</p></section>
      <section class="sec" data-section="Cache warming cadence"><h2>3. Cache warming cadence</h2><p>${para('cache', 120)}</p></section>
      <section class="sec" data-section="Remaining risk boundaries"><h2>4. Remaining risk boundaries</h2><p>${para('risk', 120)}</p></section>
    </main></body></html>`;

    // 1. Long narrative report without video -> zero qualityWarnings, non-blocking videoSuggestion recommending impulse-pharos-video
    const first = await callPublish(2, {
      projectId: 'prj_long',
      id: 'doc_long_reliability',
      title: 'Quarterly Reliability Posture',
      topic: 'Reliability',
      kind: 'report',
      summary: 'Deep quarterly reliability synthesis across four core services.',
      takeaway: 'Regional failover and queue limits cut incidents in half while one cache edge case remains.',
      html: longHtml,
    });
    expect(first.qualityWarnings).toEqual([]);
    expect(first.revisionNeeded).toBeUndefined();
    expect(first.videoSuggestion).toBeTruthy();
    expect(first.videoSuggestion.recommended).toBe(true);
    expect(first.videoSuggestion.skill).toBe('impulse-pharos-video');
    expect(first.videoSuggestion.sectionCount).toBe(4);
    expect(first.videoSuggestion.wordCount).toBeGreaterThanOrEqual(700);

    // 2. Re-publishing the same report with an embedded Impulse section clears videoSuggestion
    const withImpulse = longHtml.replace(
      '<section class="sec" data-section="Regional failover behavior">',
      '<section class="sec" data-section="Video walkthrough" data-pharos-impulse="1"><div id="imp_wrap"><div id="imp_stage"></div></div></section><section class="sec" data-section="Regional failover behavior">',
    );
    const second = await callPublish(3, {
      projectId: 'prj_long',
      id: 'doc_long_reliability',
      title: 'Quarterly Reliability Posture',
      topic: 'Reliability',
      kind: 'report',
      summary: 'Deep quarterly reliability synthesis with embedded Impulse walkthrough.',
      takeaway: 'Regional failover and queue limits cut incidents in half while one cache edge case remains.',
      html: withImpulse,
    });
    expect(second.qualityWarnings).toEqual([]);
    expect(second.videoSuggestion).toBeUndefined();

    // 3. Long checklist report does NOT suggest a video — even when republished without repeating `kind`
    const checklist = await callPublish(4, {
      projectId: 'prj_long',
      id: 'doc_long_checklist',
      title: 'Release Checklist',
      topic: 'Reliability',
      kind: 'checklist',
      summary: 'Detailed operational launch checklist.',
      takeaway: 'Complete every pre-launch verification box before opening traffic.',
      html: longHtml,
    });
    expect(checklist.videoSuggestion).toBeUndefined();

    const checklistRepublishedWithoutKind = await callPublish(5, {
      projectId: 'prj_long',
      id: 'doc_long_checklist',
      title: 'Release Checklist',
      topic: 'Reliability',
      summary: 'Updated launch checklist without repeating kind.',
      takeaway: 'Complete every pre-launch verification box before opening traffic.',
      html: longHtml,
    });
    expect(checklistRepublishedWithoutKind.videoSuggestion).toBeUndefined();

    // 4. Republishing with a declarative Motion Brief fallback also clears videoSuggestion cleanly
    const withMotionFallback = longHtml.replace(
      '<section class="sec" data-section="Regional failover behavior">',
      `<section class="sec" data-section="Motion walkthrough"><figure data-pharos-motion="walkthrough"><script type="application/json">${JSON.stringify({
        title: 'Reliability Walkthrough',
        scenes: [
          { label: 'Failover', headline: 'Regional failover cuts recovery time in half', durationSec: 5 },
          { label: 'Limits', headline: 'Queue backpressure caps cascade load cleanly', durationSec: 5 },
        ],
      })}</script></figure></section><section class="sec" data-section="Regional failover behavior">`,
    );
    const motionRes = await callPublish(6, {
      projectId: 'prj_long',
      id: 'doc_long_motion_fallback',
      title: 'Reliability With Motion Fallback',
      topic: 'Reliability',
      kind: 'report',
      summary: 'Long reliability brief using declarative motion fallback.',
      takeaway: 'Regional failover and queue limits cut incidents in half while one cache edge case remains.',
      html: withMotionFallback,
    });
    expect(motionRes.qualityWarnings).toEqual([]);
    expect(motionRes.videoSuggestion).toBeUndefined();
  });
});
