import { describe, expect, it } from 'vitest';
import {
  extractBoardBlockFromHtml,
  extractReportSectionTitles,
  hashReportHtml,
  htmlHasBoardBlock,
} from './report-meta.js';

describe('report-meta helpers', () => {
  it('parses data-section quote-aware, ignores embedded attr text and nav, and decodes entities accurately', () => {
    // Quoted '>' inside data-section must not break attribute parsing
    expect(
      extractReportSectionTitles('<section data-section="A > B"><h2>Other</h2></section>'),
    ).toEqual(['A > B']);

    // data-section="..." inside another attribute's value must NOT match
    expect(
      extractReportSectionTitles(
        `<section title='See data-section="Example" syntax'><h2>Real heading</h2></section>`,
      ),
    ).toEqual(['Real heading']);

    // Literal prose mentioning data-section="..." must NOT match
    expect(
      extractReportSectionTitles(
        '<p>Use data-section="Fake" on tags.</p><h2>Actual &amp; Verified</h2>',
      ),
    ).toEqual(['Actual & Verified']);

    // Hex entities (upper/lower case), decimal entities, and case-sensitive named arrows
    expect(
      extractReportSectionTitles(
        '<h2>Caf&#xE9; &amp; &#X20AC;100 &rArr; &rarr; &lArr; &larr;</h2>',
      ),
    ).toEqual(['Café & €100 ⇒ → ⇐ ←']);

    // Skips <nav>, <script>, <style>, and comments
    expect(
      extractReportSectionTitles(`
        <!-- <section data-section="Comment Skip"></section> -->
        <style>.x::after { content: 'data-section="Style Skip"'; }</style>
        <script>const s = '<section data-section="Script Skip"></section>';</script>
        <nav><section data-section="Nav Skip"></section></nav>
        <section data-section="Overview &mdash; Q4"></section>
      `),
    ).toEqual(['Overview — Q4']);

    // Inline elements inside <h2> join without spurious spaces (matches DOMParser textContent)
    expect(
      extractReportSectionTitles('<h2><span>Hel</span><em>lo</em> <b>World</b></h2>'),
    ).toEqual(['Hello World']);
  });

  it('extracts modern and legacy embedded board blocks quote-aware and hashes deterministically', () => {
    const board = JSON.stringify({ title: 'Map', nodes: [], edges: [] });
    const modern = `<main><script data-note="a > b" type="application/pharos-board+json">${board}</script></main>`;
    const legacy = `<main><script type="application/json" id="pharos-board">${board}</script></main>`;
    expect(htmlHasBoardBlock(modern)).toBe(true);
    expect(extractBoardBlockFromHtml(modern)).toBe(board);
    expect(htmlHasBoardBlock(legacy)).toBe(true);
    expect(extractBoardBlockFromHtml(legacy)).toBe(board);
    expect(htmlHasBoardBlock('<main><p>Plain report</p></main>')).toBe(false);
    expect(hashReportHtml(modern)).toBe(hashReportHtml(modern));
    expect(hashReportHtml(modern)).not.toBe(hashReportHtml(legacy));
  });
});
