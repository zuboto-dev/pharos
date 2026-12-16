import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { openRegularFileReadOnlyNoFollow } from './paths.js';

/** When an agent last connected to Pharos over MCP, and what it called itself. */
export interface AgentConnection {
  lastConnectedAt: string | null;
  client: string | null;
}

const FILE_NAME = 'agent-connection.json';
const MAX_AGENT_CONNECTION_BYTES = 16_384;

function resolveCanonicalHome(homeDir: string): string {
  const dirStat = lstatSync(homeDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error('Refusing to access agent connection state in symlinked or non-directory homeDir');
  }
  return realpathSync(homeDir);
}

function assertRegularTargetOrMissing(target: string): void {
  if (!existsSync(target)) return;
  const st = lstatSync(target);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing to write non-regular or symlinked ${FILE_NAME}`);
  }
}

export function readAgentConnection(homeDir: string): AgentConnection {
  let fd: number | null = null;
  try {
    const canonicalHome = resolveCanonicalHome(homeDir);
    const path = join(canonicalHome, FILE_NAME);
    const opened = openRegularFileReadOnlyNoFollow(path, canonicalHome);
    fd = opened.fd;
    if (opened.size > MAX_AGENT_CONNECTION_BYTES) {
      return { lastConnectedAt: null, client: null };
    }
    const json = JSON.parse(readFileSync(fd, 'utf-8')) as Partial<AgentConnection>;
    return {
      lastConnectedAt: typeof json.lastConnectedAt === 'string' ? json.lastConnectedAt : null,
      client: typeof json.client === 'string' ? json.client : null,
    };
  } catch {
    return { lastConnectedAt: null, client: null };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

export function recordAgentConnection(homeDir: string, client: string | null): AgentConnection {
  const record: AgentConnection = { lastConnectedAt: new Date().toISOString(), client };
  let fd: number | null = null;
  let tmp: string | null = null;
  try {
    const canonicalHome = resolveCanonicalHome(homeDir);
    const target = join(canonicalHome, FILE_NAME);
    assertRegularTargetOrMissing(target);
    tmp = join(
      canonicalHome,
      `.${FILE_NAME}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
    );
    const noFollow = fsConstants.O_NOFOLLOW ?? 0;
    fd = openSync(
      tmp,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    writeFileSync(fd, JSON.stringify(record), 'utf-8');
    closeSync(fd);
    fd = null;
    assertRegularTargetOrMissing(target);
    renameSync(tmp, target);
    tmp = null;
  } catch {
    // A failed write only means the first screen asks again after a restart
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
    if (tmp) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // Ignore temp cleanup failure
      }
    }
  }
  return record;
}

/** The client name from an MCP initialize message (or batch), or undefined when it is not one. */
export function initializeClientName(body: unknown): string | null | undefined {
  const messages = Array.isArray(body) ? body : [body];
  for (const msg of messages) {
    if (msg && typeof msg === 'object' && (msg as { method?: unknown }).method === 'initialize') {
      const params = (msg as { params?: { clientInfo?: { name?: unknown } } }).params;
      const name = params?.clientInfo?.name;
      return typeof name === 'string' ? name.slice(0, 80) : null;
    }
  }
  return undefined;
}
