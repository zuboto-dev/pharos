#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafeNetworkBindConfig,
  isLoopbackHost,
  normalizeCommitSha,
  normalizeEnvLabel,
  parseAllowedHosts,
  parseAllowedOrigins,
  parseAuthScope,
  parseBooleanEnv,
  parseMaxUploadBytes,
  parseReportFrameAncestors,
  validateAuthTokenConfig,
  type PharosAuthScope,
} from './auth.js';
import { PharosStore, parseInitialReviewMode } from './db.js';
import { createPharosHttpServer, type PharosHttpServerHandle } from './http.js';
import { parseProvenanceConfig, type ProvenanceEnvInput } from './provenance.js';
import { isDirectExecution, parseImportRoots } from './paths.js';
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
  mcpAuthToken?: string;
  authScope?: PharosAuthScope;
  cloudMode?: boolean;
  probePublicOnly?: boolean;
  maxUploadBytes?: number;
  disableReportFields?: boolean;
  envLabel?: string;
  commitSha?: string;
  reportFrameAncestors?: readonly string[];
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  importRoots?: readonly string[];
  allowUnauthenticatedLan?: boolean;
  trustProxy?: boolean;
  webauthnRpId?: string;
  webauthnOrigin?: string;
  /** `PHAROS_INITIAL_REVIEW_MODE`: 'solo' | 'strict' written only into a workspace with no stored review mode. */
  initialReviewMode?: string;
  /** Edge provenance key; defaults to `PHAROS_PROVENANCE_KEY_ID` / `PHAROS_PROVENANCE_SECRET`. */
  provenance?: ProvenanceEnvInput;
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
  const mcpAuthToken =
    (options.mcpAuthToken ?? process.env['PHAROS_MCP_AUTH_TOKEN'])?.trim() || undefined;
  const rawAuthScope = options.authScope ?? process.env['PHAROS_AUTH_SCOPE']?.trim();
  const authScope = parseAuthScope(rawAuthScope);
  const cloudMode = options.cloudMode ?? parseBooleanEnv(process.env['PHAROS_CLOUD_MODE']);
  const probePublicOnly =
    options.probePublicOnly ??
    (cloudMode || parseBooleanEnv(process.env['PHAROS_PROBE_PUBLIC_ONLY']));
  const maxUploadBytes =
    options.maxUploadBytes !== undefined || process.env['PHAROS_MAX_UPLOAD_BYTES'] !== undefined
      ? parseMaxUploadBytes(
          options.maxUploadBytes ?? process.env['PHAROS_MAX_UPLOAD_BYTES'],
          100 * 1024 * 1024,
          100 * 1024 * 1024,
        )
      : undefined;
  const disableReportFields =
    options.disableReportFields ?? parseBooleanEnv(process.env['PHAROS_DISABLE_REPORT_FIELDS']);
  const envLabel = normalizeEnvLabel(options.envLabel ?? process.env['PHAROS_ENV_LABEL']);
  const commitSha = normalizeCommitSha(options.commitSha ?? process.env['PHAROS_COMMIT_SHA']);
  const reportFrameAncestors =
    options.reportFrameAncestors ??
    parseReportFrameAncestors(process.env['PHAROS_REPORT_FRAME_ANCESTORS']);
  const allowedHosts =
    options.allowedHosts ?? parseAllowedHosts(process.env['PHAROS_ALLOWED_HOSTS']);
  const allowedOrigins =
    options.allowedOrigins ?? parseAllowedOrigins(process.env['PHAROS_ALLOWED_ORIGINS']);
  const importRoots = options.importRoots ?? parseImportRoots(process.env['PHAROS_IMPORT_ROOTS']);
  const allowUnauthenticatedLan =
    options.allowUnauthenticatedLan ?? process.env['PHAROS_ALLOW_UNAUTHENTICATED_LAN'] === '1';
  const trustProxy =
    options.trustProxy ?? parseBooleanEnv(process.env['PHAROS_TRUST_PROXY']);
  const webauthnRpId =
    (options.webauthnRpId ?? process.env['PHAROS_WEBAUTHN_RP_ID'])?.trim() || undefined;
  const webauthnOrigin =
    (options.webauthnOrigin ?? process.env['PHAROS_WEBAUTHN_ORIGIN'])?.trim() || undefined;

  // Fail closed before opening storage or binding a non-loopback listener without safe auth.
  validateAuthTokenConfig({
    authToken,
    mcpAuthToken,
    authScope,
    cloudMode,
  });
  assertSafeNetworkBindConfig({
    host,
    authEnabled: Boolean(authToken || mcpAuthToken),
    authScope,
    allowUnauthenticatedLan,
  });

  // Validate before opening the database so a bad value never touches it (fail closed).
  const initialReviewMode = parseInitialReviewMode(
    options.initialReviewMode ?? process.env['PHAROS_INITIAL_REVIEW_MODE'],
  );
  const provenanceInput: ProvenanceEnvInput = options.provenance ?? {
    keyId: process.env['PHAROS_PROVENANCE_KEY_ID'],
    secret: process.env['PHAROS_PROVENANCE_SECRET'],
  };
  parseProvenanceConfig(provenanceInput);

  const store = new PharosStore(
    options.homeDir,
    initialReviewMode ? { initialReviewMode } : undefined,
  );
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

  let handle: PharosHttpServerHandle;
  try {
    handle = createPharosHttpServer({
      store,
      provenance: provenanceInput,
      staticDir: options.staticDir ?? process.env['PHAROS_STATIC_DIR'] ?? defaultStaticDir,
      ...(authToken ? { authToken } : {}),
      ...(mcpAuthToken ? { mcpAuthToken } : {}),
      ...(authToken || mcpAuthToken ? { authScope } : {}),
      cloudMode,
      probePublicOnly,
      ...(maxUploadBytes !== undefined ? { maxUploadBytes } : {}),
      disableReportFields,
      ...(envLabel ? { envLabel } : {}),
      ...(commitSha ? { commitSha } : {}),
      ...(reportFrameAncestors.length > 0 ? { reportFrameAncestors } : {}),
      ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
      ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      ...(importRoots.length > 0 ? { importRoots } : {}),
      allowUnauthenticatedLan,
      trustProxy,
      ...(webauthnRpId ? { webauthnRpId } : {}),
      ...(webauthnOrigin ? { webauthnOrigin } : {}),
    });
  } catch (err) {
    store.close();
    throw err;
  }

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
  if (authToken || mcpAuthToken) {
    logger.log(
      `[pharos] auth: enabled (scope=${authScope}${mcpAuthToken ? ', separate-mcp-token=yes' : ''}${cloudMode ? ', cloudMode=1' : ''})`,
    );
    if (!isLoopbackHost(host) && authScope === 'mcp') {
      logger.warn(
        `[pharos] warning: PHAROS_ALLOW_UNAUTHENTICATED_LAN=1 enabled with PHAROS_AUTH_SCOPE="mcp" on "${host}"; ensure an isolated reverse proxy enforces UI/API authentication.`,
      );
    }
  } else {
    if (rawAuthScope) {
      logger.warn(
        `[pharos] warning: PHAROS_AUTH_SCOPE="${rawAuthScope}" is set without PHAROS_AUTH_TOKEN; authentication remains disabled.`,
      );
    }
    if (!isLoopbackHost(host)) {
      logger.warn(
        `[pharos] warning: PHAROS_ALLOW_UNAUTHENTICATED_LAN=1 enabled on non-loopback host "${host}" without PHAROS_AUTH_TOKEN; set PHAROS_AUTH_TOKEN when exposing Pharos on a network.`,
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
