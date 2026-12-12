import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalFrictionLedger } from './friction-ledger.js';
import { formatTranscriptAuditText, runTranscriptAudit } from './transcript-audit.js';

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

describe('Read-only transcript repair audit (Track B2)', () => {
  it('computes publish first-pass rate, polling ratios, and repair turns with strictly zero PII in output', () => {
    const root = makeTempDir('pharos-audit-test-');
    const claudeDir = join(root, 'claude', 'proj-pharos');
    const agyConv1 = join(root, 'agy', 'conv-secret-uuid-1111', '.system_generated', 'logs');
    const agyConv2 = join(root, 'agy', 'conv-secret-uuid-2222', '.system_generated', 'logs');
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(agyConv1, { recursive: true });
    mkdirSync(agyConv2, { recursive: true });

    const now = new Date('2026-12-12T08:00:00.000Z');
    const tsRecent = '2026-12-11T12:00:00.000Z';

    // Claude Code session: 2 human turns (1 discovery repair), 1 project_snapshot, 1 clean first-pass publish_document
    writeFileSync(
      join(claudeDir, 'session-alpha.jsonl'),
      [
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: { content: 'Check secret project AcmeCorp status' },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: tsRecent,
          message: {
            content: [
              { type: 'tool_use', name: 'mcp__pharos__project_snapshot', input: { projectId: 'prj_acme' } },
              {
                type: 'tool_use',
                name: 'mcp__pharos__publish_document',
                input: { id: 'doc_clean_1', title: 'Secret Brief' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: { content: 'Where did the new AcmeCorp report go? I cannot find it in inbox.' },
        }),
      ].join('\n'),
    );

    // Antigravity session 1: multi-pass publish_document retry on same doc ID + viewer clip repair turn
    writeFileSync(
      join(agyConv1, 'transcript.jsonl'),
      [
        JSON.stringify({
          type: 'USER_INPUT',
          created_at: tsRecent,
          content: 'Why is the report iframe height clipped on Pharos for client JaneDoe?',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: tsRecent,
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: { ServerName: '"pharos"', ToolName: '"list_inbox"', Arguments: '{}' },
            },
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"pharos"',
                ToolName: '"publish_document"',
                Arguments: '{"agent":"gemini","html":"<head><title>Private Plan</title></head><main>truncated...',
              },
            },
          ],
        }),
        JSON.stringify({
          type: 'GENERIC',
          created_at: tsRecent,
          content: '{"revisionNeeded": true, "qualityWarnings": ["missing visual"]}',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: tsRecent,
          tool_calls: [
            {
              name: 'call_mcp_tool',
              args: {
                ServerName: '"pharos"',
                ToolName: '"publish_document"',
                Arguments: '{"agent":"gemini","html":"<head><title>Private Plan</title></head><main>fixed',
              },
            },
          ],
        }),
      ].join('\n'),
    );

    // Antigravity session 2: non-Pharos session (must be ignored)
    writeFileSync(
      join(agyConv2, 'transcript.jsonl'),
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: tsRecent,
        content: 'Unrelated recipe question why is my soup salty?',
      }),
    );

    // Optional local friction ledger
    const frictionPath = join(root, 'friction.db');
    const ledger = new LocalFrictionLedger(frictionPath);
    ledger.record({ kind: 'quick_back', routeKind: 'portfolio', fromRouteKind: 'project', durationMs: 950 }, now);
    ledger.close();

    const report = runTranscriptAudit({
      days: 7,
      now,
      claudeProjectsDir: join(root, 'claude'),
      antigravityBrainDir: join(root, 'agy'),
      frictionDbPath: frictionPath,
    });

    expect(report.privacyGuarantee).toBe('zero_pii_aggregate_only');
    expect(report.claudeCode.sessionsScanned).toBe(1);
    expect(report.claudeCode.publishFirstPassSessions).toBe(1);
    expect(report.claudeCode.publishRetrySessions).toBe(0);
    expect(report.claudeCode.repairByCategory.discovery_uncertainty).toBe(1);

    expect(report.antigravity.sessionsScanned).toBe(1);
    expect(report.antigravity.publishFirstPassSessions).toBe(0);
    expect(report.antigravity.publishRetrySessions).toBe(1);
    expect(report.antigravity.repairByCategory.viewer_clipping_flicker).toBe(1);

    expect(report.combined.sessionsScanned).toBe(2);
    expect(report.combined.humanTurns).toBe(3);
    expect(report.combined.repairTurns).toBe(2);
    expect(report.combined.publishSessions).toBe(2);
    expect(report.combined.publishFirstPassSessions).toBe(1);
    expect(report.combined.publishFirstPassRate).toBe(0.5);
    expect(report.combined.inboxPollingSessions).toBe(1);
    expect(report.combined.snapshotPollingSessions).toBe(1);
    expect(report.combined.inboxToSnapshotRatio).toBe(1);
    expect(report.uiFriction?.totalEvents).toBe(1);

    // Strict zero-PII check across serialized JSON & formatted text
    const serialized = `${JSON.stringify(report)}\n${formatTranscriptAuditText(report)}`;
    for (const secret of ['AcmeCorp', 'JaneDoe', 'conv-secret-uuid', 'prj_acme', 'doc_clean_1', 'Secret Brief', 'Private Plan']) {
      expect(serialized).not.toContain(secret);
    }
  });
});
