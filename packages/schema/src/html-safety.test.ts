import { describe, expect, it } from 'vitest';
import {
  PHAROS_FRAME_STYLE,
  PHAROS_FRAME_STYLE_LIGHT_ONLY,
  normalizeVisualReportHtml,
  withPharosFrameStyle,
} from './html-safety.js';

describe('Report abbreviation and explained-term underline rules', () => {
  it('resets default dotted underlines on plain abbr[title] in both dark-aware and light-only frame styles', () => {
    for (const style of [PHAROS_FRAME_STYLE, PHAROS_FRAME_STYLE_LIGHT_ONLY]) {
      expect(style).toContain(':where(abbr[title]){text-decoration:none}');
    }

    const darkReport = withPharosFrameStyle(
      normalizeVisualReportHtml(
        '<main class="page pharos-editorial"><h1>Status</h1><p><abbr title="Service Level Agreement">SLA</abbr> holds.</p></main>',
        'Dark Report',
      ),
    );
    expect(darkReport).toContain(':where(abbr[title]){text-decoration:none}');

    const lightReport = withPharosFrameStyle(
      normalizeVisualReportHtml(
        '<html><head><style>body{color:#111}</style></head><body><h1>Status</h1><p><abbr title="Service Level Agreement">SLA</abbr></p></body></html>',
        'Light Report',
      ),
    );
    expect(lightReport).toContain(':where(abbr[title]){text-decoration:none}');
  });

  it('clears text-decoration (preserving del/s/ins/u) and uses a soft dotted border on [data-tip]/[data-explain] terms', () => {
    const normalized = normalizeVisualReportHtml(
      '<main class="page pharos-editorial"><p><abbr title="Service Level Agreement" data-tip="Target uptime commitment" data-explain="SLA">SLA</abbr></p></main>',
      'Explained Term',
    );
    expect(normalized).toContain(
      ':where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary){border-bottom:1px dotted var(--faint,currentColor);cursor:help}',
    );
    expect(normalized).toContain(
      ':where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary):not(del):not(s):not(ins):not(u){text-decoration:none}',
    );
  });
});
