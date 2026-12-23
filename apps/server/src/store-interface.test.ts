import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  MCP_TOOL_NAMES,
  type AttachedFile,
  type Decision,
  type PharosDocument,
  type Project,
  type ReportRequest,
  type UpsertProgressInput,
  type WorkspaceData,
} from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPharosHttpServer,
  PharosStoreError,
  type AgentConnection,
  type PharosStorePort,
  type ProjectSummaryRow,
  type StorageHealthSummary,
} from './server-api.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function unsupported(method: string): never {
  throw new PharosStoreError(`Not implemented in test adapter: ${method}`, 501);
}

/**
 * Minimal async in-memory `PharosStorePort` adapter with zero `node:sqlite` or
 * local filesystem dependencies, demonstrating how remote/cloud backends plug
 * directly into `@pharos/server`.
 */
function createInMemoryStore(options?: {
  storageHealth?: StorageHealthSummary | (() => Promise<StorageHealthSummary>);
  listBackups?: () => Promise<string[]>;
  writeSnapshot?: (dest: string) => Promise<void>;
  useCustomAgentConnection?: boolean;
  throwOnAgentConnection?: boolean;
  onPublishCalled?: () => void;
}): {
  store: PharosStorePort;
  bumpVersion: () => number;
  getRecordedAgentConnection: () => AgentConnection;
} {
  let version = 1;
  const now = '2026-12-09T10:00:00.000Z';
  const projects: Project[] = [
    {
      id: 'prj_mem_1',
      name: 'Cloud Readiness',
      slug: 'cloud-readiness',
      category: 'Operations',
      summary: 'Non-SQLite adapter verification workspace',
      goal: 'Serve Pharos HTTP, reports, and MCP without node:sqlite',
      status: 'on_track',
      accent: 'blue',
      parentProjectId: null,
      pinned: false,
      sortOrder: 0,
      currentStageId: null,
      isSample: false,
      lastViewedAt: '2026-12-08T09:00:00.000Z',
      updatedAt: now,
    },
  ];
  const documents: PharosDocument[] = [
    {
      id: 'doc_mem_1',
      projectId: 'prj_mem_1',
      folder: 'Briefs',
      title: 'Adapter Status Brief',
      kind: 'report',
      summary: 'Verifies sandboxed report delivery over PharosStorePort',
      takeaway: 'Custom storage adapters serve sandboxed HTML reports without SQLite.',
      certainty: 'confirmed',
      sourceFileIds: [],
      qualityWarnings: [],
      html: '<main class="page pharos-editorial"><h1>Adapter ready</h1><p>Served from memory.</p></main>',
      pinned: true,
      updatedAt: now,
    },
  ];

  let customAgentConnection: AgentConnection = { lastConnectedAt: null, client: null };

  const toSummary = (project: Project): ProjectSummaryRow => ({
    id: project.id,
    name: project.name,
    slug: project.slug,
    category: project.category,
    summary: project.summary,
    goal: project.goal,
    status: project.status,
    parentProjectId: project.parentProjectId ?? null,
    pinned: Boolean(project.pinned),
    archivedAt: project.archivedAt ?? null,
    sortOrder: project.sortOrder ?? 0,
    sectionName: project.sectionName ?? null,
    subprojectCount: 0,
    subprojectRollup: null,
    isSample: Boolean(project.isSample),
    currentStage: null,
    progressPercent: 100,
    completedStages: 0,
    totalStages: 0,
    openDecisions: 0,
    openRequests: 0,
    documentCount: documents.filter((d) => d.projectId === project.id).length,
    fileCount: 0,
    nextDeadline: null,
    lastViewedAt: project.lastViewedAt ?? null,
    updatedAt: project.updatedAt,
  });

  const store: PharosStorePort = {
    async close() {
      // Nothing to close for in-memory adapter
    },

    getDataVersion() {
      return version;
    },

    async getWorkspace(): Promise<WorkspaceData> {
      return {
        projects: [...projects],
        stages: [],
        items: [],
        documents: [...documents],
        files: [],
        requests: [],
        decisions: [],
      };
    },

    async listProjectsSummary(filter) {
      return projects
        .filter((p) => !filter?.status || p.status === filter.status)
        .filter(
          (p) =>
            !filter?.category || p.category.toLowerCase() === filter.category.trim().toLowerCase(),
        )
        .map(toSummary);
    },

    async getProjectSnapshot(idOrSlug) {
      const project = projects.find((p) => p.id === idOrSlug || p.slug === idOrSlug);
      if (!project) throw new PharosStoreError(`Project not found: ${idOrSlug}`, 404);
      const docs = documents.filter((d) => d.projectId === project.id);
      return {
        project,
        parentProject: null,
        subprojects: [],
        subprojectRollup: null,
        progress: {
          percent: 100,
          completedStages: 0,
          totalStages: 0,
          completedItems: 0,
          totalItems: 0,
          blockedCount: 0,
        },
        stages: [],
        items: [],
        folders: [{ name: 'Briefs', docCount: docs.length, fileCount: 0 }],
        topics: [{ name: 'Briefs', docCount: docs.length, fileCount: 0 }],
        documents: docs.map(({ html: _html, ...meta }) => ({
          ...meta,
          reportUrl: `/reports/${meta.id}`,
        })),
        files: [],
        openRequests: [],
        decisions: [],
      };
    },

    async listInbox() {
      return {
        openRequestCount: 0,
        openDecisionCount: 0,
        openNoteCount: 0,
        requests: [],
        decisions: [],
        ready: [],
        notes: [],
      };
    },

    // Intentionally returns raw stored HTML without normalizing so tests prove
    // `/reports/:docId` normalizes and frames reports at the server boundary too.
    async getDocumentHtml(docId) {
      const doc = documents.find((d) => d.id === docId);
      if (!doc) throw new PharosStoreError(`Document not found: ${docId}`, 404);
      return { title: doc.title, html: doc.html };
    },

    async getStoredFileContent(fileId) {
      throw new PharosStoreError(`File not found: ${fileId}`, 404);
    },

    async upsertProgress(rawInput: UpsertProgressInput) {
      const existing = projects.find(
        (p) =>
          (rawInput.project.id && p.id === rawInput.project.id) ||
          (rawInput.project.slug && p.slug === rawInput.project.slug),
      );
      if (existing) {
        if (rawInput.project.name) existing.name = rawInput.project.name;
        if (rawInput.project.summary) existing.summary = rawInput.project.summary;
        existing.updatedAt = new Date().toISOString();
        version += 1;
        return { project: { ...existing }, stageIds: [], itemIds: [], commentIds: [] };
      }
      const created: Project = {
        id: rawInput.project.id ?? `prj_mem_${projects.length + 1}`,
        name: rawInput.project.name ?? 'Untitled',
        slug: rawInput.project.slug ?? `project-${projects.length + 1}`,
        category: rawInput.project.category ?? 'General',
        summary: rawInput.project.summary ?? 'Created via async store port',
        goal: rawInput.project.goal ?? rawInput.project.summary ?? 'Goal',
        status: rawInput.project.status ?? 'on_track',
        accent: rawInput.project.accent ?? 'blue',
        parentProjectId: null,
        pinned: false,
        sortOrder: projects.length,
        currentStageId: null,
        isSample: false,
        updatedAt: new Date().toISOString(),
      };
      projects.push(created);
      version += 1;
      return { project: { ...created }, stageIds: [], itemIds: [], commentIds: [] };
    },

    // Intentionally skips HTML validation inside the mock store so tests prove
    // the MCP `publish_document` boundary blocks forbidden HTML itself.
    async publishDocument(rawInput) {
      options?.onPublishCalled?.();
      const doc: PharosDocument = {
        id: rawInput.id ?? `doc_mem_${documents.length + 1}`,
        projectId: rawInput.projectId,
        folder: rawInput.topic ?? rawInput.folder ?? 'Briefs',
        title: rawInput.title,
        kind: rawInput.kind ?? 'report',
        summary: rawInput.summary,
        takeaway: rawInput.takeaway,
        certainty: rawInput.certainty ?? 'confirmed',
        sourceFileIds: rawInput.sourceFileIds ?? [],
        qualityWarnings: [],
        html: rawInput.html,
        pinned: Boolean(rawInput.pinned),
        updatedAt: new Date().toISOString(),
      };
      documents.push(doc);
      return { document: doc, qualityWarnings: [], linkedItemIds: [] };
    },

    attachFile: (): Promise<AttachedFile> => unsupported('attachFile'),
    askDecision: (): Promise<Decision> => unsupported('askDecision'),
    addItemComment: () => unsupported('addItemComment'),
    addDocumentComment: () => unsupported('addDocumentComment'),
    addDecisionComment: () => unsupported('addDecisionComment'),
    resolveComment: () => unsupported('resolveComment'),
    createRequest: (): Promise<ReportRequest> => unsupported('createRequest'),
    dismissRequest: (): Promise<ReportRequest> => unsupported('dismissRequest'),
    answerDecision: (): Promise<Decision> => unsupported('answerDecision'),
    deferDecision: (): Promise<Decision> => unsupported('deferDecision'),
    declineDecision: (): Promise<Decision> => unsupported('declineDecision'),
    reopenDecision: (): Promise<Decision> => unsupported('reopenDecision'),
    markProjectViewed: () => unsupported('markProjectViewed'),
    markDocumentViewed: () => unsupported('markDocumentViewed'),
    updateDocumentFields: () => unsupported('updateDocumentFields'),
    togglePinDocument: () => unsupported('togglePinDocument'),
    createProject: () => unsupported('createProject'),
    updateProject: () => unsupported('updateProject'),
    deleteProject: () => unsupported('deleteProject'),
    reorderSidebar: () => unsupported('reorderSidebar'),
    renameSection: () => unsupported('renameSection'),
    deleteSection: () => unsupported('deleteSection'),
    updateProjectAppearance: () => unsupported('updateProjectAppearance'),
    updateProjectParent: () => unsupported('updateProjectParent'),
    updateFileLocation: () => unsupported('updateFileLocation'),
    renameDocument: () => unsupported('renameDocument'),
    deleteDocument: () => unsupported('deleteDocument'),
    renameItem: () => unsupported('renameItem'),
    deleteItem: () => unsupported('deleteItem'),
    setArchived: () => unsupported('setArchived'),
    renameTopic: () => unsupported('renameTopic'),

    ...(options?.storageHealth
      ? {
          async getStorageHealth() {
            return typeof options.storageHealth === 'function'
              ? options.storageHealth()
              : options.storageHealth!;
          },
        }
      : {}),
    ...(options?.listBackups ? { listBackups: options.listBackups } : {}),
    ...(options?.writeSnapshot ? { writeSnapshot: options.writeSnapshot } : {}),
    ...(options?.useCustomAgentConnection
      ? {
          async readAgentConnection() {
            if (options.throwOnAgentConnection) throw new Error('cache read failed');
            return customAgentConnection;
          },
          async recordAgentConnection(client: string | null) {
            if (options.throwOnAgentConnection) throw new Error('cache write failed');
            customAgentConnection = {
              lastConnectedAt: new Date().toISOString(),
              client,
            };
            return customAgentConnection;
          },
        }
      : {}),
  };

  return {
    store,
    bumpVersion: () => ++version,
    getRecordedAgentConnection: () => customAgentConnection,
  };
}

describe('PharosStorePort SQLite-free server engine seam', () => {
  it('keeps server-api, http, mcp, events, and store-interface decoupled from db.ts and node:sqlite at source and runtime', () => {
    const engineFiles = [
      'server-api.ts',
      'http.ts',
      'mcp.ts',
      'events.ts',
      'store-interface.ts',
      'report-uploads.ts',
    ];
    for (const file of engineFiles) {
      const source = readFileSync(resolve(__dirname, file), 'utf-8');
      expect(source).not.toMatch(/from\s+['"]node:sqlite['"]/);
      expect(source).not.toMatch(/from\s+['"]\.\/db\.js['"]/);
    }

    // Runtime verification against built dist/server-api.js with node:sqlite and db.js blocked
    const distServerApi = resolve(__dirname, '../dist/server-api.js');
    const distDb = resolve(__dirname, '../dist/db.js');
    if (existsSync(distServerApi) && existsSync(distDb)) {
      const probe = `
        import * as mod from 'node:module';
        const isBlocked = (s) => s === 'node:sqlite' || /(?:^|\\/)db\\.js$/.test(s);
        if (typeof mod.registerHooks === 'function') {
          mod.registerHooks({
            resolve(specifier, ctx, next) {
              if (isBlocked(specifier)) throw new Error('BLOCKED:' + specifier);
              return next(specifier, ctx);
            },
          });
        } else {
          const hook = 'export async function resolve(s, c, n) { if (s === "node:sqlite" || /(?:^|\\\\/)db\\\\.js$/.test(s)) throw new Error("BLOCKED:" + s); return n(s, c); }';
          mod.register('data:text/javascript,' + encodeURIComponent(hook));
        }
        const api = await import(${JSON.stringify(pathToFileURL(distServerApi).href)});
        let dbBlocked = false;
        try {
          await import(${JSON.stringify(pathToFileURL(distDb).href)});
        } catch (err) {
          dbBlocked = String(err).includes('BLOCKED:');
        }
        process.stdout.write(JSON.stringify({
          hasCreateHttp: typeof api.createPharosHttpServer === 'function',
          hasCreateMcp: typeof api.createPharosMcpServer === 'function',
          hasError: typeof api.PharosStoreError === 'function',
          dbBlocked,
        }));
      `;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
        encoding: 'utf-8',
      });
      const result = JSON.parse(out) as {
        hasCreateHttp: boolean;
        hasCreateMcp: boolean;
        hasError: boolean;
        dbBlocked: boolean;
      };
      expect(result).toEqual({
        hasCreateHttp: true,
        hasCreateMcp: true,
        hasError: true,
        dbBlocked: true,
      });
    }
  });

  it('serves /api/health, /api/workspace, /reports/:docId, /api/backup (501), and live /mcp on a minimal async non-SQLite store', async () => {
    let publishCalls = 0;
    const { store } = createInMemoryStore({
      onPublishCalled: () => {
        publishCalls += 1;
      },
    });
    const handle = createPharosHttpServer({
      store,
      reportFrameAncestors: ['https://embed.example.com'],
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. /api/health degrades cleanly without local filesystem paths or SQLite backups
      const healthRes = await fetch(`${url}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as Record<string, unknown>;
      expect(health['ok']).toBe(true);
      expect(health['toolCount']).toBe(8);
      expect(health['tools']).toEqual([...MCP_TOOL_NAMES]);
      expect(health['homeDir']).toBeUndefined();
      expect(health['dbPath']).toBeUndefined();
      expect(health['filesDir']).toBeUndefined();
      expect(health['backupsDir']).toBeUndefined();
      expect(health['backupCount']).toBeUndefined();
      expect(health['latestBackupAt']).toBeUndefined();

      // 2. /api/backup returns clean 501 when writeSnapshot is omitted
      const backupRes = await fetch(`${url}/api/backup`);
      expect(backupRes.status).toBe(501);
      const backupBody = (await backupRes.json()) as { error: string };
      expect(backupBody.error).toMatch(/not supported/i);

      // 3. /api/workspace returns data from the async non-SQLite store
      const wsRes = await fetch(`${url}/api/workspace`);
      expect(wsRes.status).toBe(200);
      const ws = (await wsRes.json()) as WorkspaceData;
      expect(ws.projects).toHaveLength(1);
      expect(ws.projects[0]?.id).toBe('prj_mem_1');
      expect(ws.documents).toHaveLength(1);

      // 4. /reports/:docId normalizes raw fragment HTML, applies CSP + frame-ancestors, and maps PharosStoreError(404)
      const reportRes = await fetch(`${url}/reports/doc_mem_1`);
      expect(reportRes.status).toBe(200);
      expect(reportRes.headers.get('content-security-policy')).toContain(
        'https://embed.example.com',
      );
      const reportHtml = await reportRes.text();
      expect(reportHtml).toContain('<!doctype html>');
      expect(reportHtml).toContain('data-pharos-bridge="1"');
      expect(reportHtml).toContain('data-pharos-frame="1"');
      expect(reportHtml).toContain('Adapter ready');
      expect(reportHtml).toContain('Served from memory.');

      const missingReportRes = await fetch(`${url}/reports/doc_does_not_exist`);
      expect(missingReportRes.status).toBe(404);
      const missingBody = (await missingReportRes.json()) as { error: string };
      expect(missingBody.error).toContain('doc_does_not_exist');

      // 5. /api/agent-connection starts empty (in-memory fallback without paths)
      const initialConn = (await (
        await fetch(`${url}/api/agent-connection`)
      ).json()) as AgentConnection;
      expect(initialConn).toEqual({ lastConnectedAt: null, client: null });

      // 6. Live Streamable HTTP POST /mcp: initialize + tools/list (exact 7) + list_projects + upsert_progress + publish_document guard
      const client = new Client({ name: 'port-test-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`));
      await client.connect(transport);

      try {
        // Initialize recorded client in memory without needing store.paths
        const afterInitConn = (await (
          await fetch(`${url}/api/agent-connection`)
        ).json()) as AgentConnection;
        expect(afterInitConn.client).toBe('port-test-agent');
        expect(typeof afterInitConn.lastConnectedAt).toBe('string');

        // Exact 8 tools per Charter §4
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(8);
        expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

        // list_projects works over async store and strips owner read-state keys
        const listRes = await client.callTool({ name: 'list_projects', arguments: {} });
        expect(listRes.isError).toBeFalsy();
        const listPayload = JSON.parse((listRes.content as Array<{ text: string }>)[0]!.text) as {
          count: number;
          projects: Array<Record<string, unknown>>;
        };
        expect(listPayload.count).toBe(1);
        expect(listPayload.projects[0]?.['id']).toBe('prj_mem_1');
        expect(listPayload.projects[0]?.['name']).toBe('Cloud Readiness');
        expect(listPayload.projects[0]?.['lastViewedAt']).toBeUndefined();

        // publish_document enforces HTML safety at the MCP boundary even before calling a custom store
        const unsafeRes = await client.callTool({
          name: 'publish_document',
          arguments: {
            projectId: 'prj_mem_1',
            topic: 'Briefs',
            title: 'Unsafe Report',
            summary: 'Should be blocked',
            takeaway: 'Unsafe HTML is rejected before reaching custom storage.',
            html: '<main><iframe src="https://evil.example/embed"></iframe></main>',
          },
        });
        expect(unsafeRes.isError).toBe(true);
        expect((unsafeRes.content as Array<{ text: string }>)[0]!.text).toMatch(
          /Invalid HTML visual report/i,
        );
        expect(publishCalls).toBe(0);

        // publish_document omits staged-upload guidance and rejects prepareHtmlUpload on adapters lacking atomic preconditions
        const pubTool = tools.find((t) => t.name === 'publish_document');
        expect(pubTool?.description).not.toContain('prepareHtmlUpload');
        const prepUnsupported = await client.callTool({
          name: 'publish_document',
          arguments: {
            projectId: 'prj_mem_1',
            prepareHtmlUpload: { byteLength: 512, sha256: 'a'.repeat(64) },
          },
        });
        expect(prepUnsupported.isError).toBe(true);
        expect((prepUnsupported.content as Array<{ text: string }>)[0]!.text).toMatch(
          /require an HTTP MCP server|not supported by this storage adapter/i,
        );

        // Async mutation via upsert_progress persists in the custom store
        const upsertRes = await client.callTool({
          name: 'upsert_progress',
          arguments: {
            project: {
              id: 'prj_mem_2',
              name: 'External Adapter Project',
              summary: 'Created through MCP over PharosStorePort',
            },
          },
        });
        expect(upsertRes.isError).toBeFalsy();

        const wsAfter = (await (await fetch(`${url}/api/workspace`)).json()) as WorkspaceData;
        expect(wsAfter.projects.map((p) => p.id)).toEqual(['prj_mem_1', 'prj_mem_2']);
      } finally {
        await client.close();
      }
    } finally {
      await handle.close();
      await store.close();
    }
  });

  it('supports optional getStorageHealth, custom agent-connection persistence, and PharosAuthHook together', async () => {
    const { store, getRecordedAgentConnection } = createInMemoryStore({
      storageHealth: {
        backend: 'postgres-s3',
        backups: { count: 14, latestAt: '2026-12-09T06:00:00.000Z' },
      },
      useCustomAgentConnection: true,
    });

    const handle = createPharosHttpServer({
      store,
      authenticate: async (req) => req.headers['x-api-key'] === 'valid-key',
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // Unauthenticated /api/health stays redacted
      const redactedRes = await fetch(`${url}/api/health`);
      expect(redactedRes.status).toBe(200);
      const redacted = (await redactedRes.json()) as Record<string, unknown>;
      expect(redacted['ok']).toBe(true);
      expect(redacted['authRequired']).toBe(true);
      expect(redacted['storageBackend']).toBeUndefined();
      expect(redacted['backupCount']).toBeUndefined();

      // Authenticated /api/health exposes custom storageHealth metadata
      const fullRes = await fetch(`${url}/api/health`, {
        headers: { 'x-api-key': 'valid-key' },
      });
      expect(fullRes.status).toBe(200);
      const full = (await fullRes.json()) as Record<string, unknown>;
      expect(full['storageBackend']).toBe('postgres-s3');
      expect(full['backupCount']).toBe(14);
      expect(full['latestBackupAt']).toBe('2026-12-09T06:00:00.000Z');
      expect(full['dbPath']).toBeUndefined();

      // MCP initialize delegates to store.recordAgentConnection when auth passes
      const initRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'x-api-key': 'valid-key',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'cloud-mcp-client', version: '1.0.0' },
          },
        }),
      });
      expect(initRes.status).toBe(200);
      expect(getRecordedAgentConnection().client).toBe('cloud-mcp-client');

      const connRes = await fetch(`${url}/api/agent-connection`, {
        headers: { 'x-api-key': 'valid-key' },
      });
      expect(connRes.status).toBe(200);
      const conn = (await connRes.json()) as AgentConnection;
      expect(conn.client).toBe('cloud-mcp-client');
      expect(typeof conn.lastConnectedAt).toBe('string');
    } finally {
      await handle.close();
      await store.close();
    }
  });

  it('degrades gracefully when optional hooks throw, combines getStorageHealth with listBackups, and streams custom writeSnapshot', async () => {
    // 1. Throwing optional hooks keep /api/health, /api/agent-connection, and MCP initialize green
    const throwing = createInMemoryStore({
      storageHealth: async () => {
        throw new Error('health metadata unavailable');
      },
      useCustomAgentConnection: true,
      throwOnAgentConnection: true,
    });
    const throwingHandle = createPharosHttpServer({ store: throwing.store });

    try {
      const { url } = await throwingHandle.listen(0, '127.0.0.1');
      const healthRes = await fetch(`${url}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as Record<string, unknown>;
      expect(health['ok']).toBe(true);
      expect(health['storageBackend']).toBeUndefined();

      const initRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'resilient-client', version: '1.0.0' },
          },
        }),
      });
      expect(initRes.status).toBe(200);

      const connRes = await fetch(`${url}/api/agent-connection`);
      expect(connRes.status).toBe(200);
      expect(await connRes.json()).toEqual({ lastConnectedAt: null, client: null });
    } finally {
      await throwingHandle.close();
      await throwing.store.close();
    }

    // 2. getStorageHealth (no backups) falls back to listBackups, and custom writeSnapshot streams bytes
    const dir = makeTempDir('pharos-port-snap-');
    const fakeBackupFile = join(dir, 'pharos-20261209-000000-aa11.db');
    writeFileSync(fakeBackupFile, 'backup-copy', 'utf-8');

    const withSnapshot = createInMemoryStore({
      storageHealth: { backend: 'custom-hybrid' },
      listBackups: async () => [fakeBackupFile],
      writeSnapshot: async (dest) => {
        writeFileSync(dest, 'custom-snapshot-bytes', 'utf-8');
      },
    });
    const snapshotHandle = createPharosHttpServer({ store: withSnapshot.store });

    try {
      const { url } = await snapshotHandle.listen(0, '127.0.0.1');

      const health = (await (await fetch(`${url}/api/health`)).json()) as Record<string, unknown>;
      expect(health['storageBackend']).toBe('custom-hybrid');
      expect(health['backupCount']).toBe(1);
      expect(typeof health['latestBackupAt']).toBe('string');

      const snapRes = await fetch(`${url}/api/backup`);
      expect(snapRes.status).toBe(200);
      expect(await snapRes.text()).toBe('custom-snapshot-bytes');
    } finally {
      await snapshotHandle.close();
      await withSnapshot.store.close();
    }
  });

  it('keeps server-api exports, docs/ARCHITECTURE-SEAMS.md, and optional 501 degradations in strict parity with PharosStorePort', async () => {
    const storeInterfaceSrc = readFileSync(resolve(__dirname, 'store-interface.ts'), 'utf-8');
    const serverApiSrc = readFileSync(resolve(__dirname, 'server-api.ts'), 'utf-8');
    const seamsDocSrc = readFileSync(
      resolve(__dirname, '../../../docs/ARCHITECTURE-SEAMS.md'),
      'utf-8',
    );

    // 1. Parse ONLY the explicit `export { ... } from './store-interface.js'` block in server-api.ts
    const reExportMatch = serverApiSrc.match(
      /export\s*\{([^}]*)\}\s*from\s*['"]\.\/store-interface\.js['"]/,
    );
    expect(reExportMatch).toBeTruthy();
    const reExportedFromStore = new Set(
      reExportMatch![1]!
        .split(',')
        .map((part) => part.replace(/\/\/.*$/gm, '').trim())
        .filter(Boolean)
        .map((part) => part.replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim()),
    );
    const exportedFromStore = [
      ...storeInterfaceSrc.matchAll(/^export\s+(?:interface|type|class)\s+([A-Za-z0-9_]+)/gm),
    ].map((m) => m[1]!);
    expect(exportedFromStore.length).toBeGreaterThan(20);
    expect(exportedFromStore).toContain('StoredFileDescriptor');
    expect(exportedFromStore).toContain('ReviewTaskRow');
    expect(exportedFromStore).toContain('ForceReleaseClaimOptions');
    expect(exportedFromStore).toContain('ForceReleaseClaimResult');
    for (const sym of exportedFromStore) {
      expect(
        reExportedFromStore.has(sym),
        `server-api.ts must explicitly re-export ${sym} from ./store-interface.js`,
      ).toBe(true);
    }

    // 2. Brace-match the exact `export interface PharosStorePort { ... }` body and verify every member is documented
    const portHeaderIdx = storeInterfaceSrc.indexOf('export interface PharosStorePort {');
    expect(portHeaderIdx).toBeGreaterThan(0);
    const openBraceIdx = storeInterfaceSrc.indexOf('{', portHeaderIdx);
    let depth = 0;
    let closeBraceIdx = -1;
    for (let i = openBraceIdx; i < storeInterfaceSrc.length; i += 1) {
      const ch = storeInterfaceSrc[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          closeBraceIdx = i;
          break;
        }
      }
    }
    expect(closeBraceIdx).toBeGreaterThan(openBraceIdx);
    const portBody = storeInterfaceSrc.slice(openBraceIdx + 1, closeBraceIdx);
    const portMembers = [
      ...portBody.matchAll(/^\s{2}(?:readonly\s+)?([a-zA-Z0-9_]+)\??\s*(?:\(|:)/gm),
    ].map((m) => m[1]!);
    expect(portMembers.length).toBeGreaterThan(30);
    for (const member of portMembers) {
      expect(
        seamsDocSrc,
        `docs/ARCHITECTURE-SEAMS.md must document PharosStorePort member "${member}"`,
      ).toMatch(new RegExp(`\\b${member}\\b`));
    }

    // 3. Minimal adapter omitting optional seams returns clean 501 across all optional HTTP routes
    const { store } = createInMemoryStore();
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const optional501Checks: Array<{ label: string; path: string; init?: RequestInit }> = [
        { label: 'POST /api/items/:id/release', path: '/api/items/itm_any/release', init: { method: 'POST' } },
        {
          label: 'PATCH /api/comments/:id',
          path: '/api/comments/cmt_any',
          init: {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ body: 'Updated note' }),
          },
        },
        {
          label: 'PATCH /api/projects/:id/deployments',
          path: '/api/projects/prj_mem_1/deployments',
          init: {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deployments: [{ key: 'local_dev', status: 'healthy' }] }),
          },
        },
        {
          label: 'POST /api/projects/:id/deployments/probe',
          path: '/api/projects/prj_mem_1/deployments/probe',
          init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
        },
        { label: 'DELETE /api/files/:id', path: '/api/files/file_any?confirm=1', init: { method: 'DELETE' } },
        {
          label: 'PUT /api/files/:id/content',
          path: '/api/files/file_any/content',
          init: { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'hello' },
        },
        { label: 'DELETE /api/documents/:id/seen', path: '/api/documents/doc_mem_1/seen', init: { method: 'DELETE' } },
        {
          label: 'POST /api/tidy-suggestions',
          path: '/api/tidy-suggestions',
          init: {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1' },
            body: JSON.stringify({ action: 'approve', ids: ['tdy_any'] }),
          },
        },
        { label: 'GET /api/search', path: '/api/search?q=adapter' },
        { label: 'GET /api/documents/:id/revisions', path: '/api/documents/doc_mem_1/revisions' },
        { label: 'GET /api/documents/:id/diff', path: '/api/documents/doc_mem_1/diff' },
        { label: 'GET /reports/:docId/revisions/:revNum', path: '/reports/doc_mem_1/revisions/1' },
        { label: 'GET /reports/:docId?rev=1', path: '/reports/doc_mem_1?rev=1' },
        { label: 'GET /api/friction/summary', path: '/api/friction/summary' },
        { label: 'GET /api/backup', path: '/api/backup' },
      ];
      for (const check of optional501Checks) {
        const res = await fetch(`${url}${check.path}`, check.init);
        expect(res.status, `${check.label} should return 501 when optional seam is omitted`).toBe(501);
        const body = (await res.json()) as { error: string };
        expect(body.error).toMatch(/not supported|not enabled/i);
      }

      // MCP upsert_progress with deployments must also reject cleanly when adapter omits upsertProjectDeployments
      const initRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0' },
          },
        }),
      });
      expect(initRes.status).toBe(200);
      const sessionId = initRes.headers.get('mcp-session-id');
      const mcpDepRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'upsert_progress',
            arguments: {
              project: { id: 'prj_mem_1' },
              deployments: [{ key: 'local_dev', status: 'healthy', version: 'v1.0.0' }],
            },
          },
        }),
      });
      const mcpDepText = await mcpDepRes.text();
      expect(mcpDepText).toMatch(/deployments are not supported/i);

      // 3b. POST /api/items/:id/review returns 501 when reviewItem is omitted
      const reviewRes = await fetch(`${url}/api/items/itm_mem_1/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm' }),
      });
      expect(reviewRes.status).toBe(501);

      // 3c. /api/settings/mention-groups gracefully returns [] on GET and 501 on PUT when omitted
      const getGroupsRes = await fetch(`${url}/api/settings/mention-groups`);
      expect(getGroupsRes.status).toBe(200);
      expect(await getGroupsRes.json()).toEqual({ groups: [] });
      const putGroupsRes = await fetch(`${url}/api/settings/mention-groups`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groups: [{ handle: 'backend', label: 'Backend', members: ['claude'] }],
        }),
      });
      expect(putGroupsRes.status).toBe(501);
    } finally {
      await handle.close();
      await store.close();
    }

    // 4. Async custom forceReleaseItemClaim & reviewItem hooks receive validated options over HTTP
    const seenReleaseCalls: Array<{ itemId: string; opts: unknown }> = [];
    const seenReviewCalls: Array<{ itemId: string; input: unknown }> = [];
    const custom = createInMemoryStore();
    const storeWithRelease: PharosStorePort = {
      ...custom.store,
      async forceReleaseItemClaim(itemId, opts) {
        seenReleaseCalls.push({ itemId, opts });
        return {
          id: itemId,
          projectId: 'prj_mem_1',
          released: true,
          previousClaimedBy: opts?.expectedClaimedBy ?? 'gemini',
          previousClaimedAt: opts?.expectedClaimedAt ?? null,
          status: opts?.reopenIfInProgress === false ? 'in_progress' : 'open',
        };
      },
      async reviewItem(itemId, input) {
        seenReviewCalls.push({ itemId, input });
        return {
          item: {
            id: itemId,
            projectId: 'prj_mem_1',
            title: 'Reviewed Task',
            kind: 'action',
            status: input.markDone ? 'done' : 'in_progress',
            summary: 'S',
            outcomes: [],
            dependsOnItemIds: [],
            relatedDocumentIds: [],
            evidenceFileIds: [],
            reviewers: ['Claude', 'owner'],
            reviewPolicy: input.reviewPolicy ?? 'all',
            reviewConfirmations: [
              { reviewer: 'owner', confirmedAt: '2026-12-16T10:00:00.000Z', note: input.note },
            ],
            updatedAt: '2026-12-16T10:00:00.000Z',
          },
          projectId: 'prj_mem_1',
          reviewGate: {
            required: true,
            policy: input.reviewPolicy ?? 'all',
            reviewers: ['Claude', 'owner'],
            confirmations: [
              { reviewer: 'owner', confirmedAt: '2026-12-16T10:00:00.000Z', note: input.note },
            ],
            confirmedReviewers: ['owner'],
            pendingReviewers: ['Claude'],
            satisfied: false,
          },
        };
      },
      async getMentionGroups() {
        return [{ handle: 'backend', label: 'Backend', members: ['claude', 'codex'] }];
      },
      async saveMentionGroups(input) {
        return input.groups;
      },
    };
    const customHandle = createPharosHttpServer({ store: storeWithRelease });
    try {
      const { url } = await customHandle.listen(0, '127.0.0.1');
      const res = await fetch(`${url}/api/items/itm_async_1/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reopenIfInProgress: false,
          expectedClaimedBy: 'gemini',
          expectedClaimedAt: '2026-12-15T12:00:00.000Z',
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        id: 'itm_async_1',
        projectId: 'prj_mem_1',
        released: true,
        previousClaimedBy: 'gemini',
        previousClaimedAt: '2026-12-15T12:00:00.000Z',
        status: 'in_progress',
      });
      expect(seenReleaseCalls).toEqual([
        {
          itemId: 'itm_async_1',
          opts: {
            reopenIfInProgress: false,
            expectedClaimedBy: 'gemini',
            expectedClaimedAt: '2026-12-15T12:00:00.000Z',
          },
        },
      ]);

      const revRes = await fetch(`${url}/api/items/itm_async_1/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm', note: 'LGTM', reviewPolicy: 'all' }),
      });
      expect(revRes.status).toBe(200);
      expect(seenReviewCalls).toEqual([
        {
          itemId: 'itm_async_1',
          input: { action: 'confirm', note: 'LGTM', reviewPolicy: 'all' },
        },
      ]);

      const customGroupsRes = await fetch(`${url}/api/settings/mention-groups`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groups: [{ handle: 'design', label: 'Design', members: ['gemini'] }],
        }),
      });
      expect(customGroupsRes.status).toBe(200);
      expect(await customGroupsRes.json()).toEqual({
        groups: [{ handle: 'design', label: 'Design', members: ['gemini'] }],
      });
    } finally {
      await customHandle.close();
      await storeWithRelease.close();
    }
  });
});
