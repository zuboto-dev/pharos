import type { ServerResponse } from 'node:http';
import type { PharosStorePort } from './store-interface.js';

export interface WorkspaceEventPayload {
  seq: number;
  reason: string;
  projectId?: string;
  entityId?: string;
  timestamp: string;
}

/**
 * Lightweight SSE broadcaster with automatic cross-process change detection via
 * `store.getDataVersion()` (SQLite `PRAGMA data_version`, or a monotonic counter
 * for custom storage adapters) so stdio MCP processes also trigger instant browser live-updates.
 */
export class SseHub {
  private readonly clients = new Set<ServerResponse>();
  private seq = 0;
  private lastDataVersion = 0;
  private pollTimer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private readonly store: PharosStorePort;

  constructor(store: PharosStorePort) {
    this.store = store;
    this.lastDataVersion = store.getDataVersion();
  }

  get clientCount(): number {
    return this.clients.size;
  }

  attach(res: ServerResponse): () => void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ seq: this.seq })}\n\n`);
    this.clients.add(res);
    this.ensureTimers();

    const cleanup = () => {
      this.clients.delete(res);
      if (this.clients.size === 0) {
        this.stopTimers();
      }
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    return cleanup;
  }

  broadcast(reason: string, meta?: { projectId?: string; entityId?: string }): void {
    // Non-SQLite sidecar events (e.g. agent_connected, mention_groups_updated) must not advance
    // the SQLite PRAGMA data_version baseline or they could mask concurrent external DB commits.
    if (reason !== 'agent_connected' && reason !== 'mention_groups_updated') {
      this.lastDataVersion = this.store.getDataVersion();
    }
    const payload: WorkspaceEventPayload = {
      seq: ++this.seq,
      reason,
      ...(meta?.projectId ? { projectId: meta.projectId } : {}),
      ...(meta?.entityId ? { entityId: meta.entityId } : {}),
      timestamp: new Date().toISOString(),
    };
    const frame = `event: workspace_updated\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(frame);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  close(): void {
    this.stopTimers();
    for (const client of this.clients) {
      try {
        client.end();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
  }

  private ensureTimers(): void {
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (this.clients.size === 0) return;
        try {
          const current = this.store.getDataVersion();
          if (current !== this.lastDataVersion) {
            this.lastDataVersion = current;
            this.broadcast('external_db_commit');
          }
        } catch {
          // Ignore transient read errors on shutdown
        }
      }, 600);
      this.pollTimer.unref();
    }
    if (!this.keepaliveTimer) {
      this.keepaliveTimer = setInterval(() => {
        for (const client of this.clients) {
          try {
            client.write(': keepalive\n\n');
          } catch {
            this.clients.delete(client);
          }
        }
      }, 25_000);
      this.keepaliveTimer.unref();
    }
  }

  private stopTimers(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }
}
