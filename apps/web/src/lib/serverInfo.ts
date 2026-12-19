import { useEffect, useState } from 'react';
import { useWorkspace } from '../state/workspace';

/** What /api/health says about the running server: where the workspace lives and its tools. */
export interface ServerHealth {
  version?: string;
  commitSha?: string;
  envLabel?: string;
  homeDir?: string;
  dbPath?: string;
  filesDir?: string;
  backupsDir?: string;
  backupCount?: number;
  latestBackupAt?: string | null;
  mcpEndpoint?: string;
  toolCount?: number;
  authRequired?: boolean;
  browserSignIn?: boolean;
}

/** Built-in browser sign-in & passkey session state from GET /api/auth/session. */
export interface AuthSessionInfo {
  authRequired: boolean;
  browserSignIn: boolean;
  authenticatedVia: 'cookie' | 'header' | 'custom' | 'none';
  passkeysSupported: boolean;
  passkeyCount: number;
}

/** When an agent last connected over MCP, and what it called itself. */
export interface AgentConnectionInfo {
  lastConnectedAt: string | null;
  client: string | null;
}

/** 'none' when there is no server to ask (sample data in this browser). */
export type Load<T> =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; value: T };

let signingOutInProgress = false;

export function isSigningOut(): boolean {
  return signingOutInProgress;
}

if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      signingOutInProgress = false;
      window.location.reload();
    }
  });
}

/** Redirects cleanly to `/auth/login?next=...` (preserving query + `#hash`) when a server returns 401 with `loginUrl`. */
export async function redirectIfLoginRequired(
  res: Response,
  shouldStillRedirect?: () => boolean,
): Promise<boolean> {
  if (signingOutInProgress || res.status !== 401 || typeof window === 'undefined') return false;
  if (window.location.pathname.startsWith('/auth/')) return false;
  try {
    const reader = typeof res.clone === 'function' ? res.clone() : res;
    const payload = (await reader.json().catch(() => null)) as { loginUrl?: unknown } | null;
    if (shouldStillRedirect && !shouldStillRedirect()) return false;
    if (typeof payload?.loginUrl === 'string' && payload.loginUrl.startsWith('/')) {
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      const target =
        current && current !== '/'
          ? `${payload.loginUrl}?next=${encodeURIComponent(current)}`
          : payload.loginUrl;
      window.location.assign(target);
      return true;
    }
  } catch {
    // Ignore malformed bodies
  }
  return false;
}

function useServerJson<T>(path: string, parse: (json: unknown) => T): Load<T> {
  const { connectionMode, revision } = useWorkspace();
  const [load, setLoad] = useState<Load<T>>(
    connectionMode === 'server' ? { state: 'loading' } : { state: 'none' },
  );
  useEffect(() => {
    if (connectionMode !== 'server') {
      setLoad({ state: 'none' });
      return;
    }
    const controller = new AbortController();
    fetch(path, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
    })
      .then(async (res) => {
        if (res.status === 401) {
          await redirectIfLoginRequired(res);
          return Promise.reject(new Error('401'));
        }
        return res.ok ? res.json() : Promise.reject(new Error(String(res.status)));
      })
      .then((json: unknown) => setLoad({ state: 'ready', value: parse(json) }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: 'error' });
      });
    return () => controller.abort();
    // parse is a plain function per path
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionMode, path, revision]);
  return load;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function parseHealth(json: unknown): ServerHealth {
  const o = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  return {
    version: str(o['version']),
    commitSha: str(o['commitSha']),
    envLabel: str(o['envLabel']),
    homeDir: str(o['homeDir']),
    dbPath: str(o['dbPath']),
    filesDir: str(o['filesDir']),
    backupsDir: str(o['backupsDir']),
    backupCount: typeof o['backupCount'] === 'number' ? o['backupCount'] : undefined,
    latestBackupAt: str(o['latestBackupAt']) ?? null,
    mcpEndpoint: str(o['mcpEndpoint']),
    toolCount: typeof o['toolCount'] === 'number' ? o['toolCount'] : undefined,
    authRequired: typeof o['authRequired'] === 'boolean' ? o['authRequired'] : undefined,
    browserSignIn: typeof o['browserSignIn'] === 'boolean' ? o['browserSignIn'] : undefined,
  };
}

export function parseAuthSession(json: unknown): AuthSessionInfo {
  const o = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const via = o['authenticatedVia'];
  return {
    authRequired: Boolean(o['authRequired']),
    browserSignIn: Boolean(o['browserSignIn']),
    authenticatedVia:
      via === 'cookie' || via === 'header' || via === 'custom' || via === 'none' ? via : 'none',
    passkeysSupported: Boolean(o['passkeysSupported']),
    passkeyCount: typeof o['passkeyCount'] === 'number' ? o['passkeyCount'] : 0,
  };
}

export function parseAgentConnection(json: unknown): AgentConnectionInfo {
  const o = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  return { lastConnectedAt: str(o['lastConnectedAt']) ?? null, client: str(o['client']) ?? null };
}

export function useServerHealth(): Load<ServerHealth> {
  return useServerJson('/api/health', parseHealth);
}

export function useAgentConnection(): Load<AgentConnectionInfo> {
  return useServerJson('/api/agent-connection', parseAgentConnection);
}

export function useAuthSession(): Load<AuthSessionInfo> {
  return useServerJson('/api/auth/session', parseAuthSession);
}

/** Signs out of the built-in browser session cookie and navigates to the sign-in screen. */
export async function signOutOwner(): Promise<boolean> {
  signingOutInProgress = true;
  try {
    const res = await fetch('/auth/logout', {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
      cache: 'no-store',
    });
    if (!res.ok) {
      signingOutInProgress = false;
      return false;
    }
    const json = (await res.json().catch(() => ({}))) as { redirectTo?: unknown };
    const next =
      typeof json.redirectTo === 'string' && json.redirectTo.startsWith('/')
        ? json.redirectTo
        : '/auth/login?signedOut=1';
    window.location.assign(next);
    return true;
  } catch {
    signingOutInProgress = false;
    return false;
  }
}
