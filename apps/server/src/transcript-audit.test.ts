import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

  it('counts publish-without-id followed by retry-with-returned-id as a retry, skips injected task-notifications, never writes to empty friction.db, and respects PHAROS_HOME', () => {
    const root = makeTempDir('pharos-audit-edge-');
    const claudeDir = join(root, 'claude', 'proj-pharos');
    const customHome = join(root, 'custom-home');
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(customHome, { recursive: true });

    const now = new Date('2026-12-12T08:00:00.000Z');
    const tsRecent = '2026-12-11T15:00:00.000Z';

    // Session 1: publish without id -> tool_result returns doc_new_99 + revisionNeeded -> retry with id
    // Also includes injected <task-notification> and <system-reminder> that MUST NOT count as human/repair turns.
    writeFileSync(
      join(claudeDir, 'session-retry-no-id.jsonl'),
      [
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: { content: '<task-notification>build not working, still broken</task-notification>' },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: { content: '<system-reminder>why did that fail?</system-reminder>' },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: { content: 'Publish the quarterly review' },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_use',
                name: 'mcp__pharos__publish_document',
                input: { title: 'Quarterly Review', html: '<main>v1</main>' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_result',
                content: JSON.stringify({
                  document: { id: 'doc_new_99', title: 'Quarterly Review' },
                  revisionNeeded: true,
                  qualityWarnings: ['No visual element detected'],
                }),
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_use',
                name: 'mcp__pharos__publish_document',
                input: { id: 'doc_new_99', title: 'Quarterly Review', html: '<main>v2</main>' },
              },
            ],
          },
        }),
      ].join('\n'),
    );

    // Session 2: publish with title only -> server returns doc_only_link (NO revisionNeeded) ->
    // retry passes ONLY id: doc_only_link (NO title), proving response id<->title linking works on its own.
    writeFileSync(
      join(claudeDir, 'session-retry-response-link.jsonl'),
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu_pub_1',
                name: 'mcp__pharos__publish_document',
                input: { title: 'Board Brief', html: '<main>v1</main>' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_pub_1',
                content: JSON.stringify({
                  document: { id: 'doc_only_link', title: 'Board Brief' },
                  qualityWarnings: [],
                }),
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu_pub_2',
                name: 'mcp__pharos__publish_document',
                input: { id: 'doc_only_link', html: '<main>v2</main>' },
              },
            ],
          },
        }),
      ].join('\n'),
    );

    // Session 3: clean 1-pass publish + an UNRELATED tool_result containing "revisionNeeded": true
    // (e.g. reading a source/test file) must STILL count as first-pass, NOT a false retry.
    writeFileSync(
      join(claudeDir, 'session-clean-with-unrelated-read.jsonl'),
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu_read_1',
                name: 'Read',
                input: { file_path: 'mcp.ts' },
              },
              {
                type: 'tool_use',
                id: 'tu_pub_clean',
                name: 'mcp__pharos__publish_document',
                input: { title: 'Clean Report', html: '<main>ok</main>' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsRecent,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_read_1',
                content: '{"revisionNeeded": true, "qualityWarnings": ["example in source file"]}',
              },
              {
                type: 'tool_result',
                tool_use_id: 'tu_pub_clean',
                content: JSON.stringify({
                  document: { id: 'doc_clean_9', title: 'Clean Report' },
                  qualityWarnings: [],
                }),
              },
            ],
          },
        }),
      ].join('\n'),
    );

    // Empty 0-byte friction.db inside custom PHAROS_HOME: audit MUST NOT mutate or create tables in it!
    const emptyFrictionPath = join(customHome, 'friction.db');
    writeFileSync(emptyFrictionPath, '');
    const prevPharosHome = process.env['PHAROS_HOME'];
    process.env['PHAROS_HOME'] = customHome;
    try {
      const report = runTranscriptAudit({
        days: 7,
        now,
        claudeProjectsDir: join(root, 'claude'),
        antigravityBrainDir: null,
      });

      expect(report.claudeCode.humanTurns).toBe(1);
      expect(report.claudeCode.repairTurns).toBe(0);
      expect(report.claudeCode.publishSessions).toBe(3);
      expect(report.claudeCode.publishFirstPassSessions).toBe(1);
      expect(report.claudeCode.publishRetrySessions).toBe(2);
      expect(report.uiFriction).toBeNull();
      // Strictly read-only: empty file remains 0 bytes!
      expect(statSync(emptyFrictionPath).size).toBe(0);
    } finally {
      if (prevPharosHome === undefined) delete process.env['PHAROS_HOME'];
      else process.env['PHAROS_HOME'] = prevPharosHome;
    }

    // Populated friction.db under custom PHAROS_HOME IS discovered automatically when frictionDbPath is omitted
    const populatedHome = join(root, 'populated-home');
    mkdirSync(populatedHome, { recursive: true });
    const ledger = new LocalFrictionLedger(join(populatedHome, 'friction.db'));
    ledger.record({ kind: 'report_bounce', routeKind: 'library', fromRouteKind: 'report', durationMs: 700 }, now);
    ledger.close();

    process.env['PHAROS_HOME'] = populatedHome;
    try {
      const report = runTranscriptAudit({
        days: 7,
        now,
        claudeProjectsDir: null,
        antigravityBrainDir: null,
      });
      expect(report.uiFriction?.totalEvents).toBe(1);
      expect(report.uiFriction?.countsByKind.report_bounce).toBe(1);
    } finally {
      if (prevPharosHome === undefined) delete process.env['PHAROS_HOME'];
      else process.env['PHAROS_HOME'] = prevPharosHome;
    }
  });
});
