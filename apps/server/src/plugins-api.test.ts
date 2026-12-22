import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCP_TOOL_NAMES } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { createDemoSeed } from './seed.js';

const tempDirs: string[] = [];
function makeTempHome(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function withServer(
  fn: (url: string, store: PharosStore) => Promise<void>,
  opts: { prefix: string; authToken?: string },
) {
  const store = new PharosStore(makeTempHome(opts.prefix));
  const seed = createDemoSeed();
  store.seedIfEmpty(seed.workspace, seed.starterFiles);
  const handle = createPharosHttpServer({
    store,
    ...(opts.authToken ? { authToken: opts.authToken } : {}),
  });
  const { url } = await handle.listen(0, '127.0.0.1');
  try {
    await fn(url, store);
  } finally {
    await handle.close();
    store.close();
  }
}

describe('Plugins API: Bookmarks CRUD over /api/files and Calendar .ics export', () => {
  it('keeps the strict 8-tool MCP cap unchanged', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(8);
  });

  it('creates, edits (including name, url, topic, summary), validates, and deletes bookmarks via /api/files', async () => {
    await withServer(
      async (url, store) => {
        const project = store.getWorkspace().projects[0]!;

        const createRes = await fetch(`${url}/api/files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: project.id,
            name: 'RFC 5545 Spec',
            topic: 'Standards',
            fileType: 'note',
            locationType: 'web',
            location: 'https://datatracker.ietf.org/doc/html/rfc5545',
            summary: 'iCalendar specification',
          }),
        });
        expect(createRes.status).toBe(201);
        const created = (await createRes.json()) as { file: { id: string; name: string; location: string } };
        expect(created.file.name).toBe('RFC 5545 Spec');

        // Edit name, URL (cloud auto-inferred or explicit), topic, and summary
        const patchRes = await fetch(`${url}/api/files/${encodeURIComponent(created.file.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Calendar RFC Guide',
            location: 'https://docs.google.com/document/d/abc',
            locationType: 'cloud',
            topic: 'Calendar',
            summary: 'Shared design doc',
          }),
        });
        expect(patchRes.status).toBe(200);
        const patched = (await patchRes.json()) as {
          file: { name: string; location: string; locationType: string; folder: string; summary: string };
        };
        expect(patched.file).toMatchObject({
          name: 'Calendar RFC Guide',
          location: 'https://docs.google.com/document/d/abc',
          locationType: 'cloud',
          folder: 'Calendar',
          summary: 'Shared design doc',
        });

        // Partial edit: changing only name preserves existing URL, topic, and summary
        const partialPatch = await fetch(`${url}/api/files/${encodeURIComponent(created.file.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Calendar RFC Final' }),
        });
        expect(partialPatch.status).toBe(200);
        const partialBody = (await partialPatch.json()) as {
          file: { name: string; location: string; folder: string; summary: string };
        };
        expect(partialBody.file).toMatchObject({
          name: 'Calendar RFC Final',
          location: 'https://docs.google.com/document/d/abc',
          folder: 'Calendar',
          summary: 'Shared design doc',
        });

        // Rejects unsafe schemes
        const badPatch = await fetch(`${url}/api/files/${encodeURIComponent(created.file.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            location: 'javascript:alert(1)',
            locationType: 'web',
          }),
        });
        expect(badPatch.status).toBe(400);

        // Delete requires confirm=1
        const unconfirmed = await fetch(`${url}/api/files/${encodeURIComponent(created.file.id)}`, {
          method: 'DELETE',
        });
        expect(unconfirmed.status).toBe(428);

        const deleted = await fetch(
          `${url}/api/files/${encodeURIComponent(created.file.id)}?confirm=1`,
          { method: 'DELETE' },
        );
        expect(deleted.status).toBe(200);
        expect(store.getWorkspace().files.some((f) => f.id === created.file.id)).toBe(false);
      },
      { prefix: 'pharos-bookmarks-api-' },
    );
  });

  it('serves RFC 5545 calendar feeds via GET /api/calendar.ics with filters, tz validation, and auth enforcement', async () => {
    const token = 'pharos_test_calendar_token_12345';
    await withServer(
      async (url, store) => {
        const ws = store.getWorkspace();
        const project = ws.projects[0]!;

        // Auth required when authToken is set
        const unauth = await fetch(`${url}/api/calendar.ics`);
        expect(unauth.status).toBe(401);

        const headers = { Authorization: `Bearer ${token}` };

        // Default feed
        const res = await fetch(`${url}/api/calendar.ics?tz=Asia/Seoul`, { headers });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/calendar');
        expect(res.headers.get('content-disposition')).toContain('pharos-calendar.ics');
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        const body = await res.text();
        expect(body).toContain('BEGIN:VCALENDAR\r\n');
        expect(body).toContain('BEGIN:VEVENT\r\n');
        expect(body).toContain('END:VCALENDAR\r\n');

        // Project + kinds filter
        const filtered = await fetch(
          `${url}/api/calendar.ics?projectId=${encodeURIComponent(project.id)}&kinds=stage&includeDone=1`,
          { headers },
        );
        expect(filtered.status).toBe(200);
        expect(filtered.headers.get('content-disposition')).toContain(`pharos-${project.slug}.ics`);
        const filteredBody = await filtered.text();
        expect(filteredBody).toContain('CATEGORIES:Stage target');
        expect(filteredBody).not.toContain('CATEGORIES:Task');

        // includeSamples=0 hides sample projects from the feed
        const noSamples = await fetch(`${url}/api/calendar.ics?includeSamples=0`, { headers });
        expect(noSamples.status).toBe(200);
        const noSamplesBody = await noSamples.text();
        expect(noSamplesBody).toContain('BEGIN:VCALENDAR\r\n');
        expect(noSamplesBody).not.toContain('BEGIN:VEVENT\r\n');

        // Validation errors
        const badTz = await fetch(`${url}/api/calendar.ics?tz=Not/A_Zone`, { headers });
        expect(badTz.status).toBe(400);

        const badKinds = await fetch(`${url}/api/calendar.ics?kinds=task,bogus`, { headers });
        expect(badKinds.status).toBe(400);

        const badProject = await fetch(`${url}/api/calendar.ics?projectId=prj_nope`, { headers });
        expect(badProject.status).toBe(404);
      },
      { prefix: 'pharos-calendar-api-', authToken: token },
    );
  });
});
