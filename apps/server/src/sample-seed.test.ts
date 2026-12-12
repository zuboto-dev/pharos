import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_TOOL_NAMES, lintVisualReportHtml, validateVisualReportHtml } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { sampleExplainedTermsReportHtml, sampleFillInReportHtml } from './seed-example-reports.js';
import { createDemoSeed } from './seed.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const example = (name: string) =>
  readFileSync(join(repoRoot, 'skills/pharos-reporter/examples', name), 'utf-8');

/** Words that must never reach the owner's screen: code names, internal ids and labels. */
const CODE_WORDS = /\b(SQLite|V2|v2|L1|L2|L3|MCP|JSON|stdout)\b|\b(req|dec)(?=_|\b)/g;

function codeWordsIn(where: string, text: string): string[] {
  return [...text.matchAll(CODE_WORDS)].map(
    (m) => `${where}: ${m[0]} … ${text.slice(Math.max(0, (m.index ?? 0) - 30), (m.index ?? 0) + 30)}`,
  );
}

/** Every string a person can read, skipping ids and keys (fields named id or ending in Id/Ids). */
function readableStrings(value: unknown, path = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => readableStrings(v, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) =>
      k === 'id' || /Ids?$/.test(k) || k === 'html' ? [] : readableStrings(v, `${path}.${k}`),
    );
  }
  return [];
}

function reportText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

describe('Starter seed: plain words and two example reports', () => {
  it('has no code words in any sample text, report body or starter file', () => {
    const seed = createDemoSeed();
    const found = [
      ...readableStrings(seed.workspace).flatMap(([p, s]) => codeWordsIn(p, s)),
      ...seed.workspace.documents.flatMap((d) =>
        d.html ? codeWordsIn(`${d.id} report`, reportText(d.html)) : [],
      ),
      ...seed.starterFiles.flatMap((f) =>
        typeof f.content === 'string' ? codeWordsIn(f.fileId, f.content) : [],
      ),
    ];
    expect(found).toEqual([]);
  });

  it('carries the skill examples word for word, and the web sample copy matches', () => {
    expect(sampleExplainedTermsReportHtml).toBe(example('01-capital-readiness-report.html'));
    expect(sampleFillInReportHtml).toBe(example('05-fill-in-checklist.html'));
    const web = readFileSync(
      join(repoRoot, 'apps/web/src/data/reports/skill-example-reports.ts'),
      'utf-8',
    );
    const server = readFileSync(join(repoRoot, 'apps/server/src/seed-example-reports.ts'), 'utf-8');
    const exportsOf = (s: string) => s.slice(s.indexOf('export const'));
    expect(exportsOf(web)).toBe(exportsOf(server));
  });

  it('seeds one report with exactly two explained terms and one fill-in report that saves answers', () => {
    const seed = createDemoSeed();
    const docs = seed.workspace.documents;
    const terms = docs.find((d) => d.id === 'doc_prm_capital')!;
    const form = docs.find((d) => d.id === 'doc_prm_checklist')!;
    expect(terms.html).toBe(sampleExplainedTermsReportHtml);
    expect(form.html).toBe(sampleFillInReportHtml);
    for (const html of [terms.html!, form.html!]) {
      expect(validateVisualReportHtml(html)).toEqual({ ok: true });
      expect(lintVisualReportHtml(html).warnings).toEqual([]);
    }
    // Exactly two explained terms in that report, and only there
    expect([...terms.html!.matchAll(/data-explain="([^"]+)"/g)].map((m) => m[1])).toEqual([
      'countersigned escrow receipt',
      'permit filing packet lock',
    ]);
    expect(terms.html).toMatch(/border-bottom:\s*1px dotted/);
    expect(docs.filter((d) => d.html?.includes('data-explain='))).toHaveLength(1);
    expect(docs.filter((d) => d.html?.includes('data-field='))).toHaveLength(1);

    // A fresh store serves both with the Pharos bridge, and fill-in answers save
    const home = mkdtempSync(join(tmpdir(), 'pharos-sample-'));
    homes.push(home);
    const store = new PharosStore(home);
    try {
      expect(store.seedIfEmpty(seed.workspace, seed.starterFiles)).toBe(true);
      const served = store.getDocumentHtml('doc_prm_checklist').html;
      expect(served).toContain('data-pharos-bridge="1"');
      expect((served.match(/data-field="/g) ?? []).length).toBeGreaterThanOrEqual(15);
      expect(store.getDocumentHtml('doc_prm_capital').html).toContain('data-explain="permit filing packet lock"');
      const saved = store.updateDocumentFields('doc_prm_checklist', {
        values: { site_plan_done: true, site_plan_note: 'Sheet A2' },
      });
      expect(saved.fieldValues['site_plan_done']?.value).toBe(true);
      expect(saved.fieldValues['site_plan_note']?.value).toBe('Sheet A2');
      const again = store.getWorkspace().documents.find((d) => d.id === 'doc_prm_checklist')!;
      expect(again.fieldValues?.['site_plan_note']?.value).toBe('Sheet A2');
    } finally {
      store.close();
    }
    // The agent tools stay at exactly seven
    expect(MCP_TOOL_NAMES).toHaveLength(7);
  });
});
