import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** When an agent last connected to Pharos over MCP, and what it called itself. */
export interface AgentConnection {
  lastConnectedAt: string | null;
  client: string | null;
}

const FILE_NAME = 'agent-connection.json';

function filePath(homeDir: string): string {
  return join(homeDir, FILE_NAME);
}

export function readAgentConnection(homeDir: string): AgentConnection {
  try {
    const path = filePath(homeDir);
    if (!existsSync(path)) return { lastConnectedAt: null, client: null };
    const json = JSON.parse(readFileSync(path, 'utf-8')) as Partial<AgentConnection>;
    return {
      lastConnectedAt: typeof json.lastConnectedAt === 'string' ? json.lastConnectedAt : null,
      client: typeof json.client === 'string' ? json.client : null,
    };
  } catch {
    return { lastConnectedAt: null, client: null };
  }
}

export function recordAgentConnection(homeDir: string, client: string | null): AgentConnection {
  const record: AgentConnection = { lastConnectedAt: new Date().toISOString(), client };
  try {
    writeFileSync(filePath(homeDir), JSON.stringify(record), 'utf-8');
  } catch {
    // A failed write only means the first screen asks again after a restart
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
