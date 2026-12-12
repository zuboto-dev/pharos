#!/usr/bin/env node
/**
 * Read-only weekly transcript repair audit for Pharos M4 Observational Daily-Use Gate.
 * Outputs strictly aggregate zero-PII counts across local Claude Code and Antigravity logs
 * (plus strictly read-only local SQLite friction ledger summary when present).
 *
 * Usage:
 *   node scripts/transcript-audit.mjs [--days 7 | --all] [--json]
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
let days = 7;
let jsonMode = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--json') {
    jsonMode = true;
  } else if (arg === '--all') {
    days = 0;
  } else if (arg === '--days') {
    const raw = args[i + 1];
    if (!raw || !/^\d+$/.test(raw)) {
      console.error('Invalid --days value: pass a non-negative integer (e.g. --days 7).');
      process.exit(1);
    }
    days = Number.parseInt(raw, 10);
    i += 1;
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: pnpm audit:transcripts [--days 7 | --all] [--json]');
    process.exit(0);
  } else {
    console.error(`Unknown argument: ${arg}. Run with --help for usage.`);
    process.exit(1);
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const distPath = resolve(here, '../apps/server/dist/transcript-audit.js');
if (!existsSync(distPath)) {
  console.error('Server build output not found. Run `pnpm build` first, then retry `pnpm audit:transcripts`.');
  process.exit(1);
}

const { formatTranscriptAuditText, runTranscriptAudit } = await import(pathToFileURL(distPath).href);
const report = runTranscriptAudit({ days });
if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatTranscriptAuditText(report));
}
