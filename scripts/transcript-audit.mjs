#!/usr/bin/env node
/**
 * Read-only weekly transcript repair audit for Pharos M4 Observational Daily-Use Gate.
 * Outputs strictly aggregate zero-PII counts across local Claude Code and Antigravity logs
 * (plus local SQLite friction ledger summary when present).
 *
 * Usage:
 *   node scripts/transcript-audit.mjs [--days 7] [--json]
 */
import { formatTranscriptAuditText, runTranscriptAudit } from '../apps/server/dist/transcript-audit.js';

const args = process.argv.slice(2);
let days = 7;
let jsonMode = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--json') {
    jsonMode = true;
  } else if (arg === '--all') {
    days = 0;
  } else if (arg === '--days' && args[i + 1]) {
    const parsed = Number.parseInt(args[i + 1], 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      console.error('Invalid --days value: must be a non-negative integer.');
      process.exit(1);
    }
    days = parsed;
    i += 1;
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: pnpm audit:transcripts [--days 7 | --all] [--json]');
    process.exit(0);
  }
}

const report = runTranscriptAudit({ days });
if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatTranscriptAuditText(report));
}
