#!/usr/bin/env node
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { recordAgentConnection } from './agent-connection.js';
import { parseBooleanEnv, parseMaxUploadBytes } from './auth.js';
import { PharosStore } from './db.js';
import { createPharosMcpServer } from './mcp.js';
import { isDirectExecution, parseImportRoots } from './paths.js';

export interface StartPharosMcpStdioOptions {
  homeDir?: string;
  registerSignalHandlers?: boolean;
}

export interface StartedPharosMcpStdio {
  store: PharosStore;
  server: McpServer;
  transport: StdioServerTransport;
  close: () => Promise<void>;
}

export async function startPharosMcpStdio(
  options: StartPharosMcpStdioOptions = {},
): Promise<StartedPharosMcpStdio> {
  const store = new PharosStore(options.homeDir);
  const cloudMode = parseBooleanEnv(process.env['PHAROS_CLOUD_MODE']);
  const disableReportFields = parseBooleanEnv(process.env['PHAROS_DISABLE_REPORT_FIELDS']);
  const maxUploadBytes =
    process.env['PHAROS_MAX_UPLOAD_BYTES'] !== undefined
      ? parseMaxUploadBytes(
          process.env['PHAROS_MAX_UPLOAD_BYTES'],
          100 * 1024 * 1024,
          100 * 1024 * 1024,
        )
      : undefined;
  const importRoots = cloudMode ? [] : parseImportRoots(process.env['PHAROS_IMPORT_ROOTS']);
  const server = createPharosMcpServer(store, undefined, {
    allowSourcePath: !cloudMode,
    importRoots,
    cloudMode,
    disableReportFields,
    ...(maxUploadBytes !== undefined ? { maxUploadBytes } : {}),
  });
  // Lets the first screen see that an agent connected, also over stdio
  server.server.oninitialized = () => {
    recordAgentConnection(store.paths.homeDir, server.server.getClientVersion()?.name ?? null);
  };
  const transport = new StdioServerTransport();

  let cleanedUp = false;
  const shutdownSignal = () => {
    void close().finally(() => {
      process.exit(0);
    });
  };

  const cleanupResources = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (options.registerSignalHandlers !== false) {
      process.off('SIGINT', shutdownSignal);
      process.off('SIGTERM', shutdownSignal);
    }
    store.close();
  };

  const close = async () => {
    if (cleanedUp) return;
    try {
      await server.close();
    } finally {
      cleanupResources();
    }
  };

  if (options.registerSignalHandlers !== false) {
    process.on('SIGINT', shutdownSignal);
    process.on('SIGTERM', shutdownSignal);
  }

  try {
    await server.connect(transport);
    const prevOnClose = server.server.onclose;
    server.server.onclose = () => {
      prevOnClose?.();
      cleanupResources();
    };
  } catch (err) {
    await close();
    throw err;
  }

  return { store, server, transport, close };
}

if (isDirectExecution(import.meta.url)) {
  startPharosMcpStdio().catch((err) => {
    process.stderr.write(
      `[pharos-mcp] fatal: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
