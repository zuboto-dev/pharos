#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isLoopbackHost,
  normalizeCommitSha,
  normalizeEnvLabel,
  parseAuthScope,
  parseReportFrameAncestors,
  type PharosAuthScope,
} from './auth.js';
import { PharosStore } from './db.js';
import { createPharosHttpServer, type PharosHttpServerHandle } from './http.js';
import { isDirectExecution } from './paths.js';
import { createDemoSeed } from './seed.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultStaticDir = resolve(__dirname, '../../web/dist');

export interface StartPharosServerOptions {
  port?: number;
  host?: string;
  homeDir?: string;
  seed?: boolean;
  staticDir?: string;
  authToken?: string;
  authScope?: PharosAuthScope;
  envLabel?: string;
  commitSha?: string;
  reportFrameAncestors?: readonly string[];
  registerSignalHandlers?: boolean;
  logger?: Pick<Console, 'log' | 'warn'>;
}

export interface StartedPharosServer {
  store: PharosStore;
  handle: PharosHttpServerHandle;
  info: { port: number; host: string; url: string };
  close: () => Promise<void>;
}

export async function startPharosServer(
  options: StartPharosServerOptions = {},
): Promise<StartedPharosServer> {
  const logger = options.logger ?? console;
  const rawPort = options.port ?? Number(process.env['PHAROS_PORT'] ?? 4310);
  if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    throw new Error(`Invalid port "${String(rawPort)}": expected an integer between 0 and 65535.`);
  }
  const port = rawPort;
  const host = (options.host ?? process.env['PHAROS_HOST'] ?? '127.0.0.1').trim() || '127.0.0.1';
  const shouldSeed = options.seed ?? process.env['PHAROS_SEED'] !== '0';
  const authToken = (options.authToken ?? process.env['PHAROS_AUTH_TOKEN'])?.trim() || undefined;
  const rawAuthScope = options.authScope ?? process.env['PHAROS_AUTH_SCOPE']?.trim();
  const authScope = parseAuthScope(rawAuthScope);
  const envLabel = normalizeEnvLabel(options.envLabel ?? process.env['PHAROS_ENV_LABEL']);
  const commitSha = normalizeCommitSha(options.commitSha ?? process.env['PHAROS_COMMIT_SHA']);
  const reportFrameAncestors =
    options.reportFrameAncestors ??
    parseReportFrameAncestors(process.env['PHAROS_REPORT_FRAME_ANCESTORS']);

  const store = new PharosStore(options.homeDir);
  if (shouldSeed) {
    const seed = createDemoSeed();
    const seeded = store.seedIfEmpty(seed.workspace, seed.starterFiles);
    if (seeded) {
      logger.log(`[pharos] seeded starter example workspace into ${store.paths.dbPath}`);
    }
  }
  if (store.countProjects() > 0) {
    const backupFile = store.backupDatabase(7);
    logger.log(`[pharos] backup saved: ${backupFile}`);
  }

  const handle = createPharosHttpServer({
    store,
    staticDir: options.staticDir ?? process.env['PHAROS_STATIC_DIR'] ?? defaultStaticDir,
    ...(authToken ? { authToken, authScope } : {}),
    ...(envLabel ? { envLabel } : {}),
    ...(commitSha ? { commitSha } : {}),
    ...(reportFrameAncestors.length > 0 ? { reportFrameAncestors } : {}),
  });

  let info: { port: number; host: string; url: string };
  try {
    info = await handle.listen(port, host);
  } catch (err) {
    store.close();
    throw err;
  }

  logger.log(`[pharos] server listening at ${info.url}`);
  if (envLabel || commitSha) {
    const meta = [envLabel ? `env=${envLabel}` : null, commitSha ? `sha=${commitSha}` : null]
      .filter(Boolean)
      .join(' ');
    logger.log(`[pharos] build info: ${meta}`);
  }
  if (authToken) {
    logger.log(`[pharos] auth: enabled (scope=${authScope})`);
  } else {
    if (rawAuthScope) {
      logger.warn(
        `[pharos] warning: PHAROS_AUTH_SCOPE="${rawAuthScope}" is set without PHAROS_AUTH_TOKEN; authentication remains disabled.`,
      );
    }
    if (!isLoopbackHost(host)) {
      logger.warn(
        `[pharos] warning: listening on non-loopback host "${host}" without PHAROS_AUTH_TOKEN; set PHAROS_AUTH_TOKEN when exposing Pharos on a network.`,
      );
    }
  }
  logger.log(`[pharos] sqlite db: ${store.paths.dbPath}`);
  logger.log(`[pharos] files dir: ${store.paths.filesDir}`);
  logger.log(`[pharos] mcp http:  ${info.url}/mcp (7 tools)`);
  logger.log(
    '[pharos] connect:   pnpm pharos setup (Antigravity, Claude Code, Codex, Cursor)',
  );

  let closed = false;
  const shutdownSignal = () => {
    void close().finally(() => {
      process.exit(0);
    });
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    if (options.registerSignalHandlers !== false) {
      process.off('SIGINT', shutdownSignal);
      process.off('SIGTERM', shutdownSignal);
    }
    try {
      await handle.close();
    } finally {
      store.close();
    }
  };

  if (options.registerSignalHandlers !== false) {
    process.on('SIGINT', shutdownSignal);
    process.on('SIGTERM', shutdownSignal);
  }

  return { store, handle, info, close };
}

if (isDirectExecution(import.meta.url)) {
  startPharosServer().catch((err) => {
    console.error('[pharos] startup error:', err);
    process.exit(1);
  });
}
