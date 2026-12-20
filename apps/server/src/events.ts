import type { ServerResponse } from 'node:http';
import type { PharosStorePort } from './store-interface.js';

export interface WorkspaceEventPayload {
  seq: number;
  reason: string;
  projectId?: string;
  entityId?: string;
  /** True when an ordinary broadcast also observed an external DB commit so clients reconcile preferences. */
  syncPreferences?: boolean;
  timestamp: string;
}

/**
 * Lightweight SSE broadcaster with automatic cross-process change detection via
 * `store.getDataVersion()` (SQLite `PRAGMA data_version`, or a monotonic counter
 * for custom storage adapters) so stdio MCP processes also trigger instant browser live-updates.
 */
export interface SseClientSessionMeta {
  sessionNonce?: string;
  expiresAtSec?: number;
}

export class SseHub {
  private readonly clients = new Map<ServerResponse, SseClientSessionMeta>();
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

  attach(res: ServerResponse, sessionMeta: SseClientSessionMeta = {}): () => void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ seq: this.seq })}\n\n`);
    this.clients.set(res, sessionMeta);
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

  disconnectSession(sessionNonce: string): void {
    for (const [client, meta] of this.clients) {
      if (meta.sessionNonce !== sessionNonce) continue;
      this.clients.delete(client);
      try {
        client.end();
      } catch {
        // Ignore close errors
      }
    }
    if (this.clients.size === 0) {
      this.stopTimers();
    }
  }

  broadcast(reason: string, meta?: { projectId?: string; entityId?: string }): void {
    // Events whose client handler refreshes only a narrow slice (agent connection, mention groups,
    // UI preferences, review mode) must not advance the SQLite PRAGMA data_version baseline or
    // they could mask concurrent external DB commits from a stdio MCP process.
    // Conversely, when an ordinary broadcast advances past an external DB version tick (e.g. a
    // sibling server process saving preferences), flag `syncPreferences` so clients reconcile both.
    let syncPreferences = false;
    if (
      reason !== 'agent_connected' &&
      reason !== 'mention_groups_updated' &&
      reason !== 'preferences_updated' &&
      reason !== 'review_mode_updated'
    ) {
      const current = this.store.getDataVersion();
      if (current !== this.lastDataVersion) {
        this.lastDataVersion = current;
        syncPreferences = true;
      }
    }
    const payload: WorkspaceEventPayload = {
      seq: ++this.seq,
      reason,
      ...(meta?.projectId ? { projectId: meta.projectId } : {}),
      ...(meta?.entityId ? { entityId: meta.entityId } : {}),
      ...(syncPreferences ? { syncPreferences: true } : {}),
      timestamp: new Date().toISOString(),
    };
    const frame = `event: workspace_updated\ndata: ${JSON.stringify(payload)}\n\n`;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [client, meta] of this.clients) {
      if (meta.expiresAtSec !== undefined && meta.expiresAtSec <= nowSec) {
        this.clients.delete(client);
        try {
          client.end();
        } catch {
          // Ignore
        }
        continue;
      }
      try {
        client.write(frame);
      } catch {
        this.clients.delete(client);
      }
    }
    if (this.clients.size === 0) {
      this.stopTimers();
    }
  }

  close(): void {
    this.stopTimers();
    for (const [client] of this.clients) {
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
        const nowSec = Math.floor(Date.now() / 1000);
        for (const [client, meta] of this.clients) {
          if (meta.expiresAtSec !== undefined && meta.expiresAtSec <= nowSec) {
            this.clients.delete(client);
            try {
              client.end();
            } catch {
              // Ignore
            }
            continue;
          }
          try {
            client.write(': keepalive\n\n');
          } catch {
            this.clients.delete(client);
          }
        }
        if (this.clients.size === 0) {
          this.stopTimers();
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
