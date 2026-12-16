import { escapeXml } from '../declarative-html.js';
import {
  chartTypeLabel,
  layoutChart,
  measureChartText,
  type BarScene,
  type BarTableScene,
  type ChartScene,
  type DumbbellScene,
  type LineScene,
  type PlanBarsScene,
  type QuadrantScene,
  type SankeyScene,
  type SemanticTone,
  type SwimlaneScene,
  type WaterfallScene,
} from './layout.js';
import type { ChartSourceRef, TypedChartSpec } from './schema.js';
import type { ChartTableData } from './table.js';

export const PHAROS_CHART_STYLE_MARKER = 'data-pharos-chart-style="1"';

/**
 * Zero-specificity Swiss chart stylesheet injected once when a report contains
 * compiled `<figure data-pharos-chart="...">` blocks.
 *
 * Inherits all tokens from `.pharos-editorial`, maintains full `html.dark` parity,
 * uses tabular numerals, 400/600/700 weights, 0–2 px corners, restrained monochrome +
 * 1 accent + status colors, and crisp click/keyboard focus highlighting.
 */
export const PHAROS_CHART_STYLE = `<style ${PHAROS_CHART_STYLE_MARKER}>
:where(.pharos-ch){
  --ch-bg:#ffffff;
  --ch-surface:#ffffff;
  --ch-subtle:var(--tint,#f2f2f2);
  --ch-ink:var(--ink,#111111);
  --ch-mute:var(--mute,#555555);
  --ch-faint:var(--faint,#666666);
  --ch-rule:var(--rule,#e5e5e5);
  --ch-border:var(--rule-strong,#cccccc);
  --ch-total:#262626;
  --ch-accent:var(--accent,#0047ff);
  --ch-warn:var(--slip,#b54700);
  --ch-danger:var(--danger,#c4161c);
  --ch-ok:var(--ok,#333333);
  --ch-sans:var(--sans,"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif);
  --ch-mono:var(--mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
  margin:18px 0 10px;
}
:where(html.dark .pharos-ch){
  --ch-bg:#0a0a0a;
  --ch-surface:#141414;
  --ch-subtle:var(--tint,#1c1c1c);
  --ch-ink:var(--ink,#ededed);
  --ch-mute:var(--mute,#a3a3a3);
  --ch-faint:var(--faint,#939393);
  --ch-rule:var(--rule,#2a2a2a);
  --ch-border:var(--rule-strong,#3d3d3d);
  --ch-total:#d4d4d4;
  --ch-accent:var(--accent,#6b9bff);
  --ch-warn:var(--slip,#ff9640);
  --ch-danger:var(--danger,#ff7070);
  --ch-ok:var(--ok,#d4d4d4);
}
:where(.pharos-ch .pharos-ch-scroll){overflow-x:auto;max-width:100%;padding:2px 0}
:where(.pharos-ch svg[data-pharos-ch]){display:block;width:100%;height:auto;font-family:var(--ch-sans);color:var(--ch-ink)}
:where(.pharos-ch .pharos-ch-grid){fill:none;stroke:var(--ch-rule);stroke-width:1}
:where(.pharos-ch .pharos-ch-axis){fill:none;stroke:var(--ch-border);stroke-width:1.25}
:where(.pharos-ch .pharos-ch-zero){fill:none;stroke:var(--ch-ink);stroke-width:1.25;opacity:.65}
:where(.pharos-ch .pharos-ch-divider){fill:none;stroke:var(--ch-border);stroke-width:1;stroke-dasharray:4 4}
:where(.pharos-ch .pharos-ch-frame){fill:none;stroke:var(--ch-border);stroke-width:1}
:where(.pharos-ch .pharos-ch-q-tint){fill:var(--ch-subtle)}
:where(.pharos-ch .pharos-ch-tick){fill:var(--ch-faint);font-size:11px;font-weight:400;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-axis-title){fill:var(--ch-ink);font-size:12px;font-weight:600}
:where(.pharos-ch .pharos-ch-label){fill:var(--ch-ink);font-size:12px;font-weight:400}
:where(.pharos-ch .pharos-ch-label-bold){fill:var(--ch-ink);font-size:12px;font-weight:600}
:where(.pharos-ch .pharos-ch-sub){fill:var(--ch-mute);font-size:11px;font-weight:400;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-val){fill:var(--ch-ink);font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-halo){paint-order:stroke;stroke:var(--ch-bg);stroke-width:3px;stroke-linejoin:round}
:where(.pharos-ch .pharos-ch-q-name){fill:var(--ch-faint);font-size:11.5px;font-weight:600}
:where(.pharos-ch .pharos-ch-q-name-hi){fill:var(--ch-accent);font-size:11.5px;font-weight:600}
:where(.pharos-ch .pharos-ch-key){fill:var(--ch-mute);font-size:11px;font-weight:400}
:where(.pharos-ch .pharos-ch-connector){fill:none;stroke:var(--ch-border);stroke-width:1;stroke-dasharray:2.5 2.5}
:where(.pharos-ch .pharos-ch-leader){fill:none;stroke:var(--ch-border);stroke-width:1}
:where(.pharos-ch .pharos-ch-path){fill:none;stroke:var(--ch-mute);stroke-width:1.4}
:where(.pharos-ch .pharos-ch-dep){fill:none;stroke:var(--ch-border);stroke-width:1.15}
:where(.pharos-ch .pharos-ch-arrow){fill:var(--ch-mute)}
:where(.pharos-ch .pharos-ch-dep-arrow){fill:var(--ch-border)}
:where(.pharos-ch .pharos-ch-badge-bg){fill:var(--ch-bg);stroke:var(--ch-rule);stroke-width:1}
:where(.pharos-ch .pharos-ch-badge-bg-wait){fill:var(--ch-bg);stroke:var(--ch-warn);stroke-width:1}
:where(.pharos-ch .pharos-ch-badge-text){fill:var(--ch-mute);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-badge-wait){fill:var(--ch-warn);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-lane-band){fill:var(--ch-subtle);opacity:.38}
:where(.pharos-ch .pharos-ch-step-box){fill:var(--ch-surface);stroke:var(--ch-border);stroke-width:1.25}
:where(.pharos-ch .pharos-ch-marker-today){fill:none;stroke:var(--ch-accent);stroke-width:1.25;stroke-dasharray:3 3}
:where(.pharos-ch .pharos-ch-marker-gate){fill:none;stroke:var(--ch-warn);stroke-width:1.25;stroke-dasharray:3 3}
:where(.pharos-ch .pharos-ch-marker-today-text){fill:var(--ch-accent);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-marker-gate-text){fill:var(--ch-warn);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-tone-accent){fill:var(--ch-accent)}
:where(.pharos-ch .pharos-ch-tone-warn){fill:var(--ch-warn)}
:where(.pharos-ch .pharos-ch-tone-danger){fill:var(--ch-danger)}
:where(.pharos-ch .pharos-ch-tone-total){fill:var(--ch-total)}
:where(.pharos-ch .pharos-ch-tone-ok){fill:var(--ch-ok)}
:where(.pharos-ch .pharos-ch-tone-muted){fill:var(--ch-mute)}
:where(.pharos-ch .pharos-ch-tone-neutral){fill:var(--ch-total)}
:where(.pharos-ch .pharos-ch-tone-todo){fill:var(--ch-subtle);stroke:var(--ch-border);stroke-width:1.25}
:where(.pharos-ch .pharos-ch-stroke-accent){stroke:var(--ch-accent)}
:where(.pharos-ch .pharos-ch-stroke-warn){stroke:var(--ch-warn)}
:where(.pharos-ch .pharos-ch-stroke-danger){stroke:var(--ch-danger)}
:where(.pharos-ch .pharos-ch-stroke-muted){stroke:var(--ch-mute)}
:where(.pharos-ch .pharos-ch-stroke-neutral){stroke:var(--ch-total)}
:where(.pharos-ch .pharos-ch-text-accent){fill:var(--ch-accent)}
:where(.pharos-ch .pharos-ch-text-warn){fill:var(--ch-warn)}
:where(.pharos-ch .pharos-ch-text-danger){fill:var(--ch-danger)}
:where(.pharos-ch .pharos-ch-text-muted){fill:var(--ch-mute)}
:where(.pharos-ch .pharos-ch-text-neutral){fill:var(--ch-mute)}
:where(.pharos-ch .pharos-ch-dot-hollow){fill:var(--ch-bg);stroke-width:2.25}
:where(.pharos-ch .pharos-ch-db-line){fill:none;stroke-width:2.5;stroke-linecap:round}
:where(.pharos-ch .pharos-ch-line){fill:none;stroke-width:2.25;stroke-linecap:round;stroke-linejoin:round}
:where(.pharos-ch .pharos-ch-line-dashed){stroke-dasharray:5 3.5}
:where(.pharos-ch .pharos-ch-area){fill-opacity:.09}
:where(.pharos-ch .pharos-ch-bar-track){fill:var(--ch-subtle)}
:where(.pharos-ch .pharos-ch-head-col){fill:var(--ch-mute);font-size:11px;font-weight:600}
:where(.pharos-ch .pharos-ch-target){fill:none;stroke-width:1.25;stroke-dasharray:4 3}
:where(.pharos-ch .pharos-ch-target-text){font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-head){display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 8px;flex-wrap:wrap}
:where(.pharos-ch .pharos-ch-head-only-tabs){justify-content:flex-end}
:where(.pharos-ch .pharos-ch-title){font-size:13px;font-weight:600;color:var(--ch-ink);line-height:1.35}
:where(.pharos-ch .pharos-ch-tabs){display:inline-flex;align-items:center;border:1px solid var(--ch-rule);border-radius:2px;overflow:hidden;flex-shrink:0}
:where(.pharos-ch .pharos-ch-tab){appearance:none;background:transparent;border:0;border-left:1px solid var(--ch-rule);color:var(--ch-mute);font-family:var(--ch-sans);font-size:11px;font-weight:400;line-height:1.2;padding:4px 9px;cursor:pointer}
:where(.pharos-ch .pharos-ch-tab:first-child){border-left:0}
:where(.pharos-ch .pharos-ch-tab:hover){color:var(--ch-ink);background:var(--ch-subtle)}
:where(.pharos-ch .pharos-ch-tab[aria-selected="true"]){background:var(--ch-subtle);color:var(--ch-ink);font-weight:600}
:where(.pharos-ch .pharos-ch-tab:focus-visible){outline:2px solid var(--ch-accent);outline-offset:-2px}
:where(.pharos-ch .pharos-ch-panel[hidden]){display:none}
:where(.pharos-ch .pharos-ch-table-wrap){overflow-x:auto;max-width:100%;border-top:1px solid var(--ch-rule)}
:where(.pharos-ch .pharos-ch-table){width:100%;border-collapse:collapse;font-family:var(--ch-sans);font-size:12px;line-height:1.45;color:var(--ch-ink);font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-table th){text-align:left;font-weight:600;color:var(--ch-mute);padding:7px 10px 6px 0;border-bottom:1px solid var(--ch-border);white-space:nowrap}
:where(.pharos-ch .pharos-ch-table td){text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid var(--ch-rule);vertical-align:top}
:where(.pharos-ch .pharos-ch-table .num){text-align:right;white-space:nowrap}
:where(.pharos-ch .pharos-ch-table th:last-child,.pharos-ch .pharos-ch-table td:last-child){padding-right:0}
:where(.pharos-ch .pharos-ch-sources){list-style:none;margin:0;padding:4px 0 0;border-top:1px solid var(--ch-rule);font-family:var(--ch-sans);font-size:12px;line-height:1.5;color:var(--ch-ink)}
:where(.pharos-ch .pharos-ch-src-item){display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 10px;padding:7px 0;border-bottom:1px solid var(--ch-rule)}
:where(.pharos-ch .pharos-ch-src-btn){appearance:none;background:transparent;border:0;padding:0;font-family:var(--ch-sans);font-size:12px;font-weight:600;color:var(--ch-accent);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
:where(.pharos-ch .pharos-ch-src-btn:hover){opacity:.8}
:where(.pharos-ch .pharos-ch-src-label){font-weight:600;color:var(--ch-ink)}
:where(.pharos-ch .pharos-ch-src-note){color:var(--ch-mute)}
@media print{:where(.pharos-ch .pharos-ch-tabs){display:none}}
:where(.pharos-ch .pharos-ch-badge-num){fill:var(--ch-bg);font-size:10.5px;font-weight:700;font-variant-numeric:tabular-nums}
:where(.pharos-ch .pharos-ch-ribbon){fill-opacity:.2;cursor:pointer;outline:none}
:where(.pharos-ch .pharos-ch-ribbon.pharos-ch-tone-accent){fill-opacity:.26}
:where(.pharos-ch .pharos-ch-ribbon:hover){fill-opacity:.46}
:where(.pharos-ch .pharos-ch-item){cursor:pointer;outline:none}
:where(.pharos-ch .pharos-ch-ring){fill:none;stroke:var(--ch-accent);stroke-width:2;opacity:0;pointer-events:none}
:where(.pharos-ch .pharos-ch-item:focus-visible .pharos-ch-ring,.pharos-ch .pharos-ch-ribbon:focus-visible){opacity:1;stroke:var(--ch-accent);stroke-width:1.5}
:where(.pharos-ch .pharos-ch-item:hover .pharos-ch-step-box){stroke:var(--ch-ink)}
:where(.pharos-ch .pharos-ch-item[data-ch-selected="1"] .pharos-ch-ring){opacity:1}
:where(.pharos-ch .pharos-ch-item[data-ch-selected="1"] .pharos-ch-step-box){stroke:var(--ch-accent);stroke-width:2}
:where(.pharos-ch svg[data-ch-focus] .pharos-ch-item[data-ch-dim="1"]:not(:focus-visible)){opacity:.24}
:where(.pharos-ch svg[data-ch-focus] .pharos-ch-link[data-ch-dim="1"]){opacity:.14}
:where(.pharos-ch svg[data-ch-focus] .pharos-ch-ribbon[data-ch-bright="1"]){fill-opacity:.56}
:where(.pharos-ch svg[data-ch-focus] .pharos-ch-link[data-ch-bright="1"] .pharos-ch-connector){stroke:var(--ch-accent);stroke-width:1.5}
:where(.pharos-ch svg[data-ch-focus] .pharos-ch-link[data-ch-bright="1"] .pharos-ch-path,.pharos-ch svg[data-ch-focus] .pharos-ch-link[data-ch-bright="1"] .pharos-ch-dep){stroke:var(--ch-accent);stroke-width:1.75}
:where(.pharos-ch svg[data-ch-focus] .pharos-ch-link[data-ch-bright="1"] .pharos-ch-arrow,.pharos-ch svg[data-ch-focus] .pharos-ch-link[data-ch-bright="1"] .pharos-ch-dep-arrow){fill:var(--ch-accent)}
@media (prefers-reduced-motion:no-preference){
  :where(.pharos-ch .pharos-ch-item,.pharos-ch .pharos-ch-link,.pharos-ch .pharos-ch-ribbon){transition:opacity 140ms ease,fill-opacity 140ms ease}
}
</style>`;

const FOCUS_HINT = 'Click to focus; press again or Escape to reset.';

function n(v: number): string {
  return String(Math.round(v * 10) / 10);
}

function fillToneClass(tone: SemanticTone): string {
  return `pharos-ch-tone-${tone}`;
}

function strokeToneClass(tone: SemanticTone): string {
  if (tone === 'accent' || tone === 'warn' || tone === 'danger' || tone === 'muted') {
    return `pharos-ch-stroke-${tone}`;
  }
  return 'pharos-ch-stroke-neutral';
}

function textToneClass(tone: SemanticTone): string {
  if (tone === 'accent' || tone === 'warn' || tone === 'danger' || tone === 'muted') {
    return `pharos-ch-text-${tone}`;
  }
  return 'pharos-ch-text-neutral';
}

// ── 1. Waterfall renderer ────────────────────────────────────────────────────

function renderWaterfall(scene: WaterfallScene): string {
  const parts: string[] = [];

  // Compact inline key at top-right (zero legend box)
  let keyX = scene.plot.right;
  for (let i = scene.keyItems.length - 1; i >= 0; i--) {
    const item = scene.keyItems[i]!;
    const approxW = Math.ceil(measureChartText(item.label, 11));
    keyX -= approxW;
    parts.push(
      `<text class="pharos-ch-key" x="${n(keyX)}" y="16">${escapeXml(item.label)}</text>`,
      `<rect aria-hidden="true" class="${fillToneClass(item.tone)}" x="${n(keyX - 12)}" y="8" width="8" height="8" rx="1"/>`,
    );
    keyX -= 26;
  }

  // Horizontal gridlines & Y ticks
  for (const tick of scene.yTicks) {
    const cls = Math.abs(tick.value) < 1e-9 ? 'pharos-ch-zero' : 'pharos-ch-grid';
    parts.push(
      `<line aria-hidden="true" class="${cls}" x1="${n(scene.plot.left)}" y1="${n(tick.y)}" x2="${n(scene.plot.right)}" y2="${n(tick.y)}"/>`,
      `<text class="pharos-ch-tick" x="${n(scene.plot.left - 8)}" y="${n(tick.y + 3.5)}" text-anchor="end">${escapeXml(tick.label)}</text>`,
    );
  }

  // Ensure zero baseline is always crisp even if 0 wasn't a tick
  parts.push(
    `<line aria-hidden="true" class="pharos-ch-zero" x1="${n(scene.plot.left)}" y1="${n(scene.zeroY)}" x2="${n(scene.plot.right)}" y2="${n(scene.zeroY)}"/>`,
  );

  // Bridge connectors
  for (const conn of scene.connectors) {
    parts.push(
      `<g class="pharos-ch-link" data-ch-link="${conn.index}">` +
        `<line aria-hidden="true" class="pharos-ch-connector" x1="${n(conn.x1)}" y1="${n(conn.y)}" x2="${n(conn.x2)}" y2="${n(conn.y)}"/>` +
        `</g>`,
    );
  }

  // Bars + tabular value labels + x-axis labels
  for (const bar of scene.bars) {
    const tip =
      bar.kind === 'delta'
        ? `${bar.label}: ${bar.exactValueText} (running ${bar.runningText})${bar.note ? ` · ${bar.note}` : ''} — ${FOCUS_HINT}`
        : `${bar.label}: ${bar.exactValueText}${bar.note ? ` · ${bar.note}` : ''} — ${FOCUS_HINT}`;
    const labelEls = bar.labelLines
      .map(
        (line, k) =>
          `<text class="pharos-ch-sub" x="${n(bar.cx)}" y="${n(scene.xLabelBaseY + k * 15)}" text-anchor="middle">${escapeXml(line)}</text>`,
      )
      .join('');
    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${bar.label}: ${bar.exactValueText}`)}" data-ch-focus="i-${bar.index}" data-ch-item="${bar.index}" data-ch-reach-items="${bar.index}" data-ch-reach-links="${bar.reachLinks.join(',')}">` +
        `<title>${escapeXml(tip)}</title>` +
        `<rect class="${fillToneClass(bar.tone)}" x="${n(bar.x)}" y="${n(bar.y)}" width="${n(bar.w)}" height="${n(bar.h)}" rx="1.5"/>` +
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(bar.x - 3)}" y="${n(bar.y - 3)}" width="${n(bar.w + 6)}" height="${n(bar.h + 6)}" rx="2"/>` +
        `<text class="pharos-ch-val" x="${n(bar.cx)}" y="${n(bar.valueY)}" text-anchor="middle">${escapeXml(bar.valueText)}</text>` +
        `${labelEls}` +
        `</g>`,
    );
  }

  return parts.join('');
}

// ── 2. Sankey renderer ───────────────────────────────────────────────────────

function renderSankey(scene: SankeyScene): string {
  const parts: string[] = [];

  // Optional stage headings
  for (const heading of scene.columnHeadings) {
    parts.push(
      `<text class="pharos-ch-axis-title" x="${n(heading.x)}" y="${n(heading.y)}" text-anchor="${heading.anchor}">${escapeXml(heading.text)}</text>`,
    );
  }

  // Flow ribbons (interactive too!)
  for (const r of scene.ribbons) {
    const tip = `${r.fromLabel} → ${r.toLabel}: ${r.valueText} (${r.sharePercent}% of ${r.fromLabel})${r.note ? ` · ${r.note}` : ''} — ${FOCUS_HINT}`;
    parts.push(
      `<path class="pharos-ch-link pharos-ch-ribbon ${fillToneClass(r.tone)}" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${r.fromLabel} to ${r.toLabel}: ${r.valueText}`)}" data-ch-focus="l-${r.index}" data-ch-link="${r.index}" data-ch-reach-items="${r.reachItems.join(',')}" data-ch-reach-links="${r.reachLinks.join(',')}" d="${r.d}">` +
        `<title>${escapeXml(tip)}</title></path>`,
    );
  }

  // Node bars + direct labels + totals
  for (const node of scene.nodes) {
    const tip = `${node.label}: ${node.valueText}${node.note ? ` · ${node.note}` : ''} — ${FOCUS_HINT}`;
    const lineEls = node.labelLines
      .map(
        (line, k) =>
          `<text class="pharos-ch-label-bold pharos-ch-halo" x="${n(node.labelX)}" y="${n(node.labelTopY + k * 14.5)}" text-anchor="${node.labelAnchor}">${escapeXml(line)}</text>`,
      )
      .join('');
    const valY = node.labelTopY + node.labelLines.length * 14.5;
    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${node.label}: ${node.valueText}`)}" data-ch-focus="i-${node.index}" data-ch-item="${node.index}" data-ch-reach-items="${node.reachItems.join(',')}" data-ch-reach-links="${node.reachLinks.join(',')}">` +
        `<title>${escapeXml(tip)}</title>` +
        `<rect class="${fillToneClass(node.tone)}" x="${n(node.x)}" y="${n(node.y)}" width="${n(node.w)}" height="${n(node.h)}" rx="1.5"/>` +
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(node.x - 3)}" y="${n(node.y - 3)}" width="${n(node.w + 6)}" height="${n(node.h + 6)}" rx="2"/>` +
        `${lineEls}` +
        `<text class="pharos-ch-sub pharos-ch-halo" x="${n(node.labelX)}" y="${n(valY)}" text-anchor="${node.labelAnchor}">${escapeXml(node.valueText)}</text>` +
        `</g>`,
    );
  }

  return parts.join('');
}

// ── 3. Quadrant renderer ─────────────────────────────────────────────────────

function renderQuadrant(scene: QuadrantScene): string {
  const parts: string[] = [];
  const { left, right, top, bottom, midX, midY } = scene.plot;

  // Highlighted quadrant wash (if set)
  if (scene.highlight) {
    const qx = scene.highlight === 'topLeft' || scene.highlight === 'bottomLeft' ? left : midX;
    const qy = scene.highlight === 'topLeft' || scene.highlight === 'topRight' ? top : midY;
    const qw = scene.highlight === 'topLeft' || scene.highlight === 'bottomLeft' ? midX - left : right - midX;
    const qh = scene.highlight === 'topLeft' || scene.highlight === 'topRight' ? midY - top : bottom - midY;
    parts.push(
      `<rect aria-hidden="true" class="pharos-ch-q-tint" x="${n(qx)}" y="${n(qy)}" width="${n(qw)}" height="${n(qh)}"/>`,
    );
  }

  // Outer matrix frame & center crosshair dividers
  parts.push(
    `<rect aria-hidden="true" class="pharos-ch-frame" x="${n(left)}" y="${n(top)}" width="${n(right - left)}" height="${n(bottom - top)}" rx="1"/>`,
    `<line aria-hidden="true" class="pharos-ch-divider" x1="${n(midX)}" y1="${n(top)}" x2="${n(midX)}" y2="${n(bottom)}"/>`,
    `<line aria-hidden="true" class="pharos-ch-divider" x1="${n(left)}" y1="${n(midY)}" x2="${n(right)}" y2="${n(midY)}"/>`,
  );

  // Quadrant corner titles
  for (const q of scene.quadrantLabels) {
    const cls = q.highlighted ? 'pharos-ch-q-name-hi' : 'pharos-ch-q-name';
    parts.push(
      `<text class="${cls}" x="${n(q.x)}" y="${n(q.y)}" text-anchor="${q.anchor}">${escapeXml(q.text)}</text>`,
    );
  }

  // Axes & Low/High endpoints
  const plotMidX = (left + right) / 2;
  const plotMidY = (top + bottom) / 2;
  parts.push(
    `<text class="pharos-ch-tick" x="${n(left)}" y="${n(bottom + 18)}" text-anchor="start">${escapeXml(scene.xAxis.low)}</text>`,
    `<text class="pharos-ch-tick" x="${n(right)}" y="${n(bottom + 18)}" text-anchor="end">${escapeXml(scene.xAxis.high)}</text>`,
    `<text class="pharos-ch-axis-title" x="${n(plotMidX)}" y="${n(bottom + 38)}" text-anchor="middle">${escapeXml(scene.xAxis.label)}</text>`,
    `<text class="pharos-ch-tick" x="${n(left - 10)}" y="${n(top + 12)}" text-anchor="end">${escapeXml(scene.yAxis.high)}</text>`,
    `<text class="pharos-ch-tick" x="${n(left - 10)}" y="${n(bottom - 4)}" text-anchor="end">${escapeXml(scene.yAxis.low)}</text>`,
    `<text class="pharos-ch-axis-title" x="16" y="${n(plotMidY)}" text-anchor="middle" transform="rotate(-90 16 ${n(plotMidY)})">${escapeXml(scene.yAxis.label)}</text>`,
  );

  // Points (direct labels or numbered badges)
  for (const pt of scene.points) {
    const tip = `${pt.label} (${pt.quadrantName} · ${scene.xAxis.label}: ${pt.xVal}, ${scene.yAxis.label}: ${pt.yVal})${pt.note ? ` · ${pt.note}` : ''} — ${FOCUS_HINT}`;
    const inner: string[] = [`<title>${escapeXml(tip)}</title>`];

    if (pt.text?.leader) {
      const [lx1, ly1, lx2, ly2] = pt.text.leader;
      inner.push(
        `<line aria-hidden="true" class="pharos-ch-leader" x1="${n(lx1)}" y1="${n(ly1)}" x2="${n(lx2)}" y2="${n(ly2)}"/>`,
      );
    }

    if (pt.badgeNumber !== undefined) {
      inner.push(
        `<circle class="${fillToneClass(pt.tone)}" cx="${n(pt.x)}" cy="${n(pt.y)}" r="${n(pt.r)}"/>`,
        `<text class="pharos-ch-badge-num" x="${n(pt.x)}" y="${n(pt.y + 3.5)}" text-anchor="middle">${pt.badgeNumber}</text>`,
      );
    } else {
      inner.push(
        `<circle class="${fillToneClass(pt.tone)}" cx="${n(pt.x)}" cy="${n(pt.y)}" r="${n(pt.r)}"/>`,
      );
      if (pt.text) {
        const cls = pt.emphasis ? 'pharos-ch-label-bold pharos-ch-halo' : 'pharos-ch-label pharos-ch-halo';
        inner.push(
          `<text class="${cls}" x="${n(pt.text.x)}" y="${n(pt.text.y)}" text-anchor="${pt.text.anchor}">${escapeXml(pt.label)}</text>`,
        );
      }
    }

    inner.push(
      `<circle aria-hidden="true" class="pharos-ch-ring" cx="${n(pt.x)}" cy="${n(pt.y)}" r="${n(pt.r + 3.5)}"/>`,
    );

    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${pt.label}, ${pt.quadrantName}`)}" data-ch-focus="i-${pt.index}" data-ch-item="${pt.index}" data-ch-reach-items="${pt.index}" data-ch-reach-links="">${inner.join('')}</g>`,
    );
  }

  // Numbered fallback key below X-axis
  for (const entry of scene.numberedKey) {
    const idx = entry.number - 1;
    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${entry.number}. ${entry.label}`)}" data-ch-focus="i-${idx}" data-ch-item="${idx}" data-ch-reach-items="${idx}" data-ch-reach-links="">` +
        `<circle aria-hidden="true" class="${fillToneClass(entry.tone)}" cx="${n(entry.x + 8)}" cy="${n(entry.y - 4)}" r="7.5"/>` +
        `<text aria-hidden="true" class="pharos-ch-badge-num" x="${n(entry.x + 8)}" y="${n(entry.y - 0.5)}" text-anchor="middle">${entry.number}</text>` +
        `<text class="pharos-ch-sub" x="${n(entry.x + 21)}" y="${n(entry.y)}">${escapeXml(entry.label)}</text>` +
        `</g>`,
    );
  }

  return parts.join('');
}

// ── 4. Swimlane renderer ─────────────────────────────────────────────────────

const SWIM_STATUS_TONE: Record<'done' | 'active' | 'waiting' | 'blocked', SemanticTone> = {
  done: 'ok',
  active: 'accent',
  waiting: 'warn',
  blocked: 'danger',
};

function renderSwimlane(scene: SwimlaneScene): string {
  const parts: string[] = [];

  // Horizontal lane bands, dividers, and left lane titles
  for (const lane of scene.lanes) {
    if (lane.index % 2 === 1) {
      parts.push(
        `<rect aria-hidden="true" class="pharos-ch-lane-band" x="0" y="${n(lane.y)}" width="${n(scene.width)}" height="${n(lane.h)}"/>`,
      );
    }
    if (lane.index > 0) {
      parts.push(
        `<line aria-hidden="true" class="pharos-ch-grid" x1="0" y1="${n(lane.y)}" x2="${n(scene.width)}" y2="${n(lane.y)}"/>`,
      );
    }
    const baseY = lane.cy - ((lane.labelLines.length - 1) * 15.5) / 2 + 4;
    lane.labelLines.forEach((line, k) => {
      parts.push(
        `<text class="pharos-ch-label-bold" x="6" y="${n(baseY + k * 15.5)}">${escapeXml(line)}</text>`,
      );
    });
  }

  // Vertical separator between lane header column and workflow area
  const firstLane = scene.lanes[0];
  const lastLane = scene.lanes[scene.lanes.length - 1];
  if (firstLane && lastLane) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-axis" x1="${n(scene.laneHeaderW - 4)}" y1="${n(firstLane.y)}" x2="${n(scene.laneHeaderW - 4)}" y2="${n(lastLane.y + lastLane.h)}"/>`,
    );
  }

  // Handoff arrows (under steps, badges on top)
  for (const h of scene.handoffs) {
    const dashAttr = h.dashed ? ' stroke-dasharray="4 3"' : '';
    const badge = h.label
      ? `<rect aria-hidden="true" class="${h.label.isWait ? 'pharos-ch-badge-bg-wait' : 'pharos-ch-badge-bg'}" x="${n(h.label.x - h.label.w / 2)}" y="${n(h.label.y - h.label.h / 2)}" width="${n(h.label.w)}" height="${n(h.label.h)}" rx="2"/>` +
        `<text class="${h.label.isWait ? 'pharos-ch-badge-wait' : 'pharos-ch-badge-text'}" x="${n(h.label.x)}" y="${n(h.label.y + 3.5)}" text-anchor="middle">${escapeXml(h.label.text)}</text>`
      : '';
    parts.push(
      `<g class="pharos-ch-link" data-ch-link="${h.index}">` +
        `<path aria-hidden="true" class="pharos-ch-path" d="${h.d}"${dashAttr}/>` +
        `<path aria-hidden="true" class="pharos-ch-arrow" transform="translate(${n(h.head.x)} ${n(h.head.y)}) rotate(${n(h.head.angle)})" d="M-7,-3.8 L0,0 L-7,3.8 Z"/>` +
        `${badge}</g>`,
    );
  }

  // Steps & milestones
  for (const step of scene.steps) {
    const meta = [step.laneLabel, step.status, step.wait ? `waits ${step.wait}` : undefined, step.note]
      .filter(Boolean)
      .join(' · ');
    const tip = `${step.label} (${meta}) — ${FOCUS_HINT}`;
    const body: string[] = [`<title>${escapeXml(tip)}</title>`];

    if (step.kind === 'milestone') {
      const dmY = step.cy;
      const r = 9;
      const tone: SemanticTone = step.status ? SWIM_STATUS_TONE[step.status] : 'accent';
      const pts = `${n(step.cx)},${n(dmY - r)} ${n(step.cx + r)},${n(dmY)} ${n(step.cx)},${n(dmY + r)} ${n(step.cx - r)},${n(dmY)}`;
      body.push(`<polygon class="${fillToneClass(tone)}" points="${pts}"/>`);
      step.labelLines.forEach((line, k) => {
        body.push(
          `<text class="pharos-ch-label-bold pharos-ch-halo" x="${n(step.cx)}" y="${n(dmY + 21 + k * 14)}" text-anchor="middle">${escapeXml(line)}</text>`,
        );
      });
      body.push(
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(step.x - 2)}" y="${n(dmY - r - 4)}" width="${n(step.w + 4)}" height="${n(r + 24 + step.labelLines.length * 14)}" rx="2"/>`,
      );
    } else {
      body.push(
        `<rect class="pharos-ch-step-box" x="${n(step.x)}" y="${n(step.y)}" width="${n(step.w)}" height="${n(step.h)}" rx="2"/>`,
      );
      if (step.status) {
        const dotTone = SWIM_STATUS_TONE[step.status];
        body.push(
          `<rect aria-hidden="true" class="${fillToneClass(dotTone)}" x="${n(step.x + 8)}" y="${n(step.cy - 3.5)}" width="7" height="7" rx="1"/>`,
        );
      }
      const textCx = step.status ? step.x + 10 + (step.w - 10) / 2 : step.cx;
      const startY = step.cy - ((step.labelLines.length - 1) * 15.5) / 2 + 4;
      step.labelLines.forEach((line, k) => {
        body.push(
          `<text class="pharos-ch-label" x="${n(textCx)}" y="${n(startY + k * 15.5)}" text-anchor="middle">${escapeXml(line)}</text>`,
        );
      });
      body.push(
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(step.x - 3)}" y="${n(step.y - 3)}" width="${n(step.w + 6)}" height="${n(step.h + 6)}" rx="2"/>`,
      );
    }

    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${step.label} (${step.laneLabel})`)}" data-ch-focus="i-${step.index}" data-ch-item="${step.index}" data-ch-reach-items="${step.reachItems.join(',')}" data-ch-reach-links="${step.reachLinks.join(',')}">${body.join('')}</g>`,
    );
  }

  return parts.join('');
}

// ── 5. Plan Bars renderer ────────────────────────────────────────────────────

function renderPlanBars(scene: PlanBarsScene): string {
  const parts: string[] = [];

  // Vertical gridlines & date ticks
  const tickY = scene.plot.top - 8;
  for (const tick of scene.ticks) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-grid" x1="${n(tick.x)}" y1="${n(scene.plot.top)}" x2="${n(tick.x)}" y2="${n(scene.plot.bottom)}"/>`,
      `<text class="pharos-ch-tick" x="${n(tick.x)}" y="${n(tickY)}" text-anchor="middle">${escapeXml(tick.label)}</text>`,
    );
  }

  // Top timeline baseline
  parts.push(
    `<line aria-hidden="true" class="pharos-ch-axis" x1="0" y1="${n(scene.plot.top)}" x2="${n(scene.width)}" y2="${n(scene.plot.top)}"/>`,
  );

  // Lane headers
  for (const header of scene.laneHeaders) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-axis" x1="0" y1="${n(header.y + 24)}" x2="${n(scene.width)}" y2="${n(header.y + 24)}"/>`,
      `<text class="pharos-ch-label-bold pharos-ch-halo" x="2" y="${n(header.y + 18)}">${escapeXml(header.label)}</text>`,
    );
  }

  // Dependency connectors (under bars)
  for (const dep of scene.dependencies) {
    parts.push(
      `<g class="pharos-ch-link" data-ch-link="${dep.index}">` +
        `<path aria-hidden="true" class="pharos-ch-dep" d="${dep.d}"/>` +
        `<path aria-hidden="true" class="pharos-ch-dep-arrow" transform="translate(${n(dep.head.x)} ${n(dep.head.y)}) rotate(${n(dep.head.angle)})" d="M-5.5,-3 L0,0 L-5.5,3 Z"/>` +
        `</g>`,
    );
  }

  // Today / Gate vertical markers
  for (const m of scene.markers) {
    const lineCls = m.kind === 'today' ? 'pharos-ch-marker-today' : 'pharos-ch-marker-gate';
    const textCls = m.kind === 'today' ? 'pharos-ch-marker-today-text' : 'pharos-ch-marker-gate-text';
    parts.push(
      `<g aria-label="${escapeXml(`${m.label} (${m.dateText})`)}">` +
        `<line aria-hidden="true" class="${lineCls}" x1="${n(m.x)}" y1="${n(scene.plot.top - 2)}" x2="${n(m.x)}" y2="${n(scene.plot.bottom)}"/>` +
        `<text class="${textCls}" x="${n(m.labelX)}" y="${n(m.labelY)}" text-anchor="middle">${escapeXml(m.label)}</text>` +
        `</g>`,
    );
  }

  // Bars & milestone diamonds
  for (const item of scene.items) {
    const tip = `${item.label} · ${item.whenText} · ${item.status}${item.lane ? ` · ${item.lane}` : ''}${item.note ? ` · ${item.note}` : ''} — ${FOCUS_HINT}`;
    const body: string[] = [`<title>${escapeXml(tip)}</title>`];

    body.push(
      `<text class="pharos-ch-label" x="2" y="${n(item.y + 4)}">${escapeXml(item.fittedLabel)}</text>`,
    );

    if (item.isMilestone) {
      const r = 7;
      const pts = `${n(item.x0)},${n(item.y - r)} ${n(item.x0 + r)},${n(item.y)} ${n(item.x0)},${n(item.y + r)} ${n(item.x0 - r)},${n(item.y)}`;
      body.push(
        `<polygon class="${fillToneClass(item.tone)}" points="${pts}"/>`,
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(item.x0 - r - 3)}" y="${n(item.y - r - 3)}" width="${n((r + 3) * 2)}" height="${n((r + 3) * 2)}" rx="2"/>`,
      );
    } else {
      const bw = Math.max(6, item.x1 - item.x0);
      const by = item.y - item.barH / 2;
      body.push(
        `<rect class="${fillToneClass(item.tone)}" x="${n(item.x0)}" y="${n(by)}" width="${n(bw)}" height="${n(item.barH)}" rx="2"/>`,
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(item.x0 - 3)}" y="${n(by - 3)}" width="${n(bw + 6)}" height="${n(item.barH + 6)}" rx="2"/>`,
      );
    }

    body.push(
      `<text class="pharos-ch-sub pharos-ch-halo" x="${n(item.durationX)}" y="${n(item.y + 3.5)}" text-anchor="${item.durationAnchor}">${escapeXml(item.durationText)}</text>`,
    );

    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${item.label}: ${item.whenText}`)}" data-ch-focus="i-${item.index}" data-ch-item="${item.index}" data-ch-reach-items="${item.reachItems.join(',')}" data-ch-reach-links="${item.reachLinks.join(',')}">${body.join('')}</g>`,
    );
  }

  return parts.join('');
}

// ── 6. Dumbbell renderer ─────────────────────────────────────────────────────

function renderDumbbell(scene: DumbbellScene): string {
  const parts: string[] = [];

  // Inline endpoint key above the plot track (hollow = first, solid = second)
  const keyX = scene.plot.left + 8;
  const firstW = Math.ceil(measureChartText(scene.firstLabel, 11));
  parts.push(
    `<circle aria-hidden="true" class="pharos-ch-dot-hollow pharos-ch-stroke-neutral" cx="${n(keyX)}" cy="14" r="4.5"/>`,
    `<text class="pharos-ch-key" x="${n(keyX + 10)}" y="18">${escapeXml(scene.firstLabel)}</text>`,
    `<circle aria-hidden="true" class="pharos-ch-tone-neutral" cx="${n(keyX + firstW + 28)}" cy="14" r="4.5"/>`,
    `<text class="pharos-ch-key" x="${n(keyX + firstW + 38)}" y="18">${escapeXml(scene.secondLabel)}</text>`,
  );

  // Vertical gridlines & bottom X ticks
  for (const tick of scene.ticks) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-grid" x1="${n(tick.x)}" y1="${n(scene.plot.top)}" x2="${n(tick.x)}" y2="${n(scene.plot.bottom)}"/>`,
      `<text class="pharos-ch-tick" x="${n(tick.x)}" y="${n(scene.plot.bottom + 18)}" text-anchor="middle">${escapeXml(tick.label)}</text>`,
    );
  }

  // Bottom baseline rule
  parts.push(
    `<line aria-hidden="true" class="pharos-ch-axis" x1="${n(scene.plot.left)}" y1="${n(scene.plot.bottom)}" x2="${n(scene.plot.right)}" y2="${n(scene.plot.bottom)}"/>`,
  );

  // Dumbbell rows
  for (const row of scene.rows) {
    const tip = `${row.label}: ${scene.firstLabel} ${row.firstText} → ${scene.secondLabel} ${row.secondText} (${row.deltaText})${row.note ? ` · ${row.note}` : ''} — ${FOCUS_HINT}`;
    const strokeCls = strokeToneClass(row.tone);
    const fillCls = fillToneClass(row.tone);
    const deltaCls = textToneClass(row.tone);
    const labelStartY = row.y - ((row.labelLines.length - 1) * 15) / 2 + 4;
    const labelEls = row.labelLines
      .map(
        (line, k) =>
          `<text class="pharos-ch-label-bold" x="2" y="${n(labelStartY + k * 15)}">${escapeXml(line)}</text>`,
      )
      .join('');

    // Subtle directional chevron in the middle when gap >= 26px
    const dx = row.x2 - row.x1;
    let chevron = '';
    if (Math.abs(dx) >= 26) {
      const mx = (row.x1 + row.x2) / 2;
      const dir = dx > 0 ? 1 : -1;
      chevron = `<path aria-hidden="true" class="pharos-ch-path ${strokeCls}" d="M${n(mx - dir * 3)},${n(row.y - 3.5)} L${n(mx + dir * 2.5)},${n(row.y)} L${n(mx - dir * 3)},${n(row.y + 3.5)}"/>`;
    }

    const ringX = Math.min(row.x1, row.x2) - row.r - 4;
    const ringW = Math.abs(dx) + (row.r + 4) * 2;

    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(`${row.label}: ${row.rangeText}, ${row.deltaText}`)}" data-ch-focus="i-${row.index}" data-ch-item="${row.index}" data-ch-reach-items="${row.index}" data-ch-reach-links="">` +
        `<title>${escapeXml(tip)}</title>` +
        `<line aria-hidden="true" class="pharos-ch-grid" x1="${n(scene.plot.left)}" y1="${n(row.y)}" x2="${n(scene.plot.right)}" y2="${n(row.y)}" opacity=".45"/>` +
        `${labelEls}` +
        `<line aria-hidden="true" class="pharos-ch-db-line ${strokeCls}" x1="${n(row.x1)}" y1="${n(row.y)}" x2="${n(row.x2)}" y2="${n(row.y)}"/>` +
        `${chevron}` +
        `<circle aria-hidden="true" class="pharos-ch-dot-hollow ${strokeCls}" cx="${n(row.x1)}" cy="${n(row.y)}" r="${n(row.r)}"/>` +
        `<circle aria-hidden="true" class="${fillCls}" cx="${n(row.x2)}" cy="${n(row.y)}" r="${n(row.r)}"/>` +
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(ringX)}" y="${n(row.y - row.r - 4)}" width="${n(ringW)}" height="${n((row.r + 4) * 2)}" rx="2"/>` +
        `<text class="pharos-ch-sub" x="${n(scene.rangeColX)}" y="${n(row.y + 4)}" text-anchor="end">${escapeXml(row.rangeText)}</text>` +
        `<text class="pharos-ch-val ${deltaCls}" x="${n(scene.deltaColX)}" y="${n(row.y + 4)}" text-anchor="end">${escapeXml(row.deltaText)}</text>` +
        `</g>`,
    );
  }

  return parts.join('');
}

// ── 7. Bar renderer ──────────────────────────────────────────────────────────

function renderBar(scene: BarScene): string {
  const parts: string[] = [];

  // Compact inline top-right series key (zero detached legend box)
  if (scene.keyItems.length > 1) {
    let keyX = scene.plot.right;
    for (let i = scene.keyItems.length - 1; i >= 0; i--) {
      const item = scene.keyItems[i]!;
      const approxW = Math.ceil(measureChartText(item.label, 11));
      keyX -= approxW;
      parts.push(
        `<text class="pharos-ch-key" x="${n(keyX)}" y="16">${escapeXml(item.label)}</text>`,
        `<rect aria-hidden="true" class="${fillToneClass(item.tone)}" x="${n(keyX - 12)}" y="8" width="8" height="8" rx="1"/>`,
      );
      keyX -= 26;
    }
  }

  if (scene.orientation === 'horizontal') {
    for (const tick of scene.ticks) {
      parts.push(
        `<line aria-hidden="true" class="pharos-ch-grid" x1="${n(tick.pos)}" y1="${n(scene.plot.top)}" x2="${n(tick.pos)}" y2="${n(scene.plot.bottom)}"/>`,
        `<text class="pharos-ch-tick" x="${n(tick.pos)}" y="${n(scene.plot.bottom + 18)}" text-anchor="middle">${escapeXml(tick.label)}</text>`,
      );
    }
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-zero" x1="${n(scene.zeroPos)}" y1="${n(scene.plot.top)}" x2="${n(scene.zeroPos)}" y2="${n(scene.plot.bottom)}"/>`,
    );
  } else {
    for (const tick of scene.ticks) {
      parts.push(
        `<line aria-hidden="true" class="pharos-ch-grid" x1="${n(scene.plot.left)}" y1="${n(tick.pos)}" x2="${n(scene.plot.right)}" y2="${n(tick.pos)}"/>`,
        `<text class="pharos-ch-tick" x="${n(scene.plot.left - 8)}" y="${n(tick.pos + 3.5)}" text-anchor="end">${escapeXml(tick.label)}</text>`,
      );
    }
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-zero" x1="${n(scene.plot.left)}" y1="${n(scene.zeroPos)}" x2="${n(scene.plot.right)}" y2="${n(scene.zeroPos)}"/>`,
    );
  }

  // Category labels
  for (const cat of scene.categories) {
    const lineH = scene.orientation === 'horizontal' ? 15 : 14;
    const baseY =
      scene.orientation === 'horizontal'
        ? cat.y - ((cat.lines.length - 1) * lineH) / 2 + 4
        : cat.y;
    for (let li = 0; li < cat.lines.length; li++) {
      parts.push(
        `<text class="pharos-ch-label" x="${n(cat.x)}" y="${n(baseY + li * lineH)}" text-anchor="${cat.anchor}">${escapeXml(cat.lines[li]!)}</text>`,
      );
    }
  }

  // Bars
  const multiSeries = scene.keyItems.length > 1;
  for (const bar of scene.bars) {
    const reachItems = multiSeries
      ? scene.bars
          .filter((b) => b.seriesIndex === bar.seriesIndex)
          .map((b) => b.index)
          .join(',')
      : String(bar.index);
    const titleLabel = bar.seriesLabel
      ? `${bar.categoryLabel} · ${bar.seriesLabel}: ${bar.valueText}`
      : `${bar.categoryLabel}: ${bar.valueText}`;
    const tip = `${titleLabel}${bar.note ? ` — ${bar.note}` : ''}\n${FOCUS_HINT}`;
    const valEl = bar.valLabel
      ? `<text class="pharos-ch-val pharos-ch-halo" x="${n(bar.valLabel.x)}" y="${n(bar.valLabel.y)}" text-anchor="${bar.valLabel.anchor}">${escapeXml(bar.valLabel.text)}</text>`
      : '';
    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(titleLabel)}" data-ch-focus="b-${bar.index}" data-ch-item="${bar.index}" data-ch-reach-items="${reachItems}" data-ch-reach-links="">` +
        `<title>${escapeXml(tip)}</title>` +
        `<rect class="${fillToneClass(bar.tone)}" x="${n(bar.x)}" y="${n(bar.y)}" width="${n(bar.w)}" height="${n(bar.h)}" rx="1.5"/>` +
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(bar.x - 2)}" y="${n(bar.y - 2)}" width="${n(bar.w + 4)}" height="${n(bar.h + 4)}" rx="2"/>` +
        `${valEl}</g>`,
    );
  }

  // Stacked totals
  for (const tot of scene.stackTotals) {
    parts.push(
      `<text class="pharos-ch-val pharos-ch-halo" x="${n(tot.x)}" y="${n(tot.y)}" text-anchor="${tot.anchor}">${escapeXml(tot.text)}</text>`,
    );
  }

  // Optional target threshold line
  if (scene.target) {
    const strokeCls = strokeToneClass(scene.target.tone);
    const textCls = textToneClass(scene.target.tone);
    if (scene.orientation === 'horizontal') {
      parts.push(
        `<line aria-hidden="true" class="pharos-ch-target ${strokeCls}" x1="${n(scene.target.pos)}" y1="${n(scene.plot.top)}" x2="${n(scene.target.pos)}" y2="${n(scene.plot.bottom)}"/>`,
        `<text class="pharos-ch-target-text pharos-ch-halo ${textCls}" x="${n(scene.target.labelX)}" y="${n(scene.target.labelY)}" text-anchor="${scene.target.anchor}">${escapeXml(scene.target.label)}</text>`,
      );
    } else {
      parts.push(
        `<line aria-hidden="true" class="pharos-ch-target ${strokeCls}" x1="${n(scene.plot.left)}" y1="${n(scene.target.pos)}" x2="${n(scene.plot.right)}" y2="${n(scene.target.pos)}"/>`,
        `<text class="pharos-ch-target-text pharos-ch-halo ${textCls}" x="${n(scene.target.labelX)}" y="${n(scene.target.labelY)}" text-anchor="${scene.target.anchor}">${escapeXml(scene.target.label)}</text>`,
      );
    }
  }

  return parts.join('');
}

// ── 8. Line renderer ─────────────────────────────────────────────────────────

function renderLine(scene: LineScene): string {
  const parts: string[] = [];

  for (const tick of scene.yTicks) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-grid" x1="${n(scene.plot.left)}" y1="${n(tick.y)}" x2="${n(scene.plot.right)}" y2="${n(tick.y)}"/>`,
      `<text class="pharos-ch-tick" x="${n(scene.plot.left - 8)}" y="${n(tick.y + 3.5)}" text-anchor="end">${escapeXml(tick.label)}</text>`,
    );
  }
  if (scene.zeroY !== null) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-zero" x1="${n(scene.plot.left)}" y1="${n(scene.zeroY)}" x2="${n(scene.plot.right)}" y2="${n(scene.zeroY)}"/>`,
    );
  }
  parts.push(
    `<line aria-hidden="true" class="pharos-ch-axis" x1="${n(scene.plot.left)}" y1="${n(scene.plot.bottom)}" x2="${n(scene.plot.right)}" y2="${n(scene.plot.bottom)}"/>`,
  );
  for (const tick of scene.xTicks) {
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-axis" x1="${n(tick.x)}" y1="${n(scene.plot.bottom)}" x2="${n(tick.x)}" y2="${n(scene.plot.bottom + 4)}"/>`,
      `<text class="pharos-ch-tick" x="${n(tick.labelX)}" y="${n(scene.plot.bottom + 18)}" text-anchor="middle">${escapeXml(tick.label)}</text>`,
    );
  }

  // Optional target threshold line
  if (scene.target) {
    const strokeCls = strokeToneClass(scene.target.tone);
    const textCls = textToneClass(scene.target.tone);
    parts.push(
      `<line aria-hidden="true" class="pharos-ch-target ${strokeCls}" x1="${n(scene.plot.left)}" y1="${n(scene.target.y)}" x2="${n(scene.plot.right)}" y2="${n(scene.target.y)}"/>`,
      `<text class="pharos-ch-target-text pharos-ch-halo ${textCls}" x="${n(scene.target.labelX)}" y="${n(scene.target.labelY)}" text-anchor="start">${escapeXml(scene.target.label)}</text>`,
    );
  }

  for (const s of scene.series) {
    const strokeCls = strokeToneClass(s.tone);
    const fillCls = fillToneClass(s.tone);
    const textCls = textToneClass(s.tone);
    const dashCls = s.dashed ? ' pharos-ch-line-dashed' : '';
    const lastPt = s.points[s.points.length - 1]!;
    const summaryLabel = `${s.label}: latest ${lastPt.valueText} (${lastPt.xLabel})`;
    const tip = `${summaryLabel}${s.note ? ` — ${s.note}` : ''}\n${FOCUS_HINT}`;

    const areaEl = s.areaPath
      ? `<path aria-hidden="true" class="pharos-ch-area ${fillCls}" d="${s.areaPath}"/>`
      : '';
    const lineEls = s.segments
      .map((seg) => {
        if (seg.length === 1) return '';
        const d = seg.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${n(p.x)},${n(p.y)}`).join(' ');
        return `<path aria-hidden="true" class="pharos-ch-line ${strokeCls}${dashCls}" d="${d}"/>`;
      })
      .join('');

    const isolatedPts = s.segments.filter((seg) => seg.length === 1).map((seg) => seg[0]!);
    const dotPts = scene.showDots
      ? s.points
      : [...new Set([...isolatedPts, lastPt])];
    const dotEls = dotPts
      .map(
        (p) =>
          `<circle class="${fillCls}" cx="${n(p.x)}" cy="${n(p.y)}" r="${p === lastPt ? '3.5' : '2.8'}"><title>${escapeXml(`${s.label} · ${p.xLabel}: ${p.valueText}`)}</title></circle>`,
      )
      .join('');

    const leaderEl =
      Math.abs(s.endLabel.y - s.endLabel.anchorY) > 3
        ? `<path aria-hidden="true" class="pharos-ch-leader" d="M${n(s.endLabel.pointX + 4)},${n(s.endLabel.anchorY)} L${n(s.endLabel.x - 3)},${n(s.endLabel.y)}"/>`
        : '';
    const endRingW = Math.ceil(measureChartText(s.endLabel.text, 11.5, true)) + 8;

    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(summaryLabel)}" data-ch-focus="s-${s.index}" data-ch-item="${s.index}" data-ch-reach-items="${s.index}" data-ch-reach-links="">` +
        `<title>${escapeXml(tip)}</title>` +
        `${areaEl}${lineEls}${dotEls}${leaderEl}` +
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(s.endLabel.x - 4)}" y="${n(s.endLabel.y - 9)}" width="${n(endRingW)}" height="18" rx="2"/>` +
        `<text class="pharos-ch-val ${textCls}" x="${n(s.endLabel.x)}" y="${n(s.endLabel.y + 4)}" text-anchor="start">${escapeXml(s.endLabel.text)}</text>` +
        `</g>`,
    );
  }

  return parts.join('');
}

// ── 9. Bar Table renderer ────────────────────────────────────────────────────

function renderBarTable(scene: BarTableScene): string {
  const parts: string[] = [];

  // Column header row + bottom border rule
  parts.push(
    `<text class="pharos-ch-head-col" x="2" y="${n(scene.headerY)}" text-anchor="start">${escapeXml(scene.labelHeading)}</text>`,
    `<text class="pharos-ch-head-col" x="${n(scene.valColX)}" y="${n(scene.headerY)}" text-anchor="end">${escapeXml(scene.valueHeading)}</text>`,
  );
  for (const col of scene.extraColumns) {
    parts.push(
      `<text class="pharos-ch-head-col" x="${n(col.colX)}" y="${n(scene.headerY)}" text-anchor="end">${escapeXml(col.label)}</text>`,
    );
  }
  parts.push(
    `<line aria-hidden="true" class="pharos-ch-axis" x1="0" y1="${n(scene.headerRuleY)}" x2="${n(scene.width)}" y2="${n(scene.headerRuleY)}"/>`,
  );

  const trackW = Math.max(4, scene.barRight - scene.barLeft);
  for (const row of scene.rows) {
    const labelStartY = row.y - ((row.labelLines.length - 1) * 15) / 2 + 4;
    const labelEls = row.labelLines
      .map(
        (line, li) =>
          `<text class="pharos-ch-label" x="2" y="${n(labelStartY + li * 15)}" text-anchor="start">${escapeXml(line)}</text>`,
      )
      .join('');
    const extraEls = row.extraTexts
      .map(
        (txt, ci) =>
          `<text class="pharos-ch-sub" x="${n(scene.extraColumns[ci]!.colX)}" y="${n(row.y + 4)}" text-anchor="end">${escapeXml(txt)}</text>`,
      )
      .join('');
    const zeroEl =
      scene.zeroX !== null
        ? `<line aria-hidden="true" class="pharos-ch-zero" x1="${n(scene.zeroX)}" y1="${n(row.barY - 2)}" x2="${n(scene.zeroX)}" y2="${n(row.barY + row.barH + 2)}"/>`
        : '';
    const extraTip =
      row.extraTexts.length > 0
        ? ` · ${scene.extraColumns.map((c, ci) => `${c.label}: ${row.extraTexts[ci]}`).join(', ')}`
        : '';
    const aria = `${row.label}: ${row.fullValueText}${extraTip}`;
    const tip = `${aria}${row.note ? ` — ${row.note}` : ''}\n${FOCUS_HINT}`;
    const rowBottom = row.rowTop + row.rowH;

    parts.push(
      `<g class="pharos-ch-item" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(aria)}" data-ch-focus="bt-${row.index}" data-ch-item="${row.index}" data-ch-reach-items="${row.index}" data-ch-reach-links="">` +
        `<title>${escapeXml(tip)}</title>` +
        `<line aria-hidden="true" class="pharos-ch-grid" x1="0" y1="${n(rowBottom)}" x2="${n(scene.width)}" y2="${n(rowBottom)}"/>` +
        `${labelEls}` +
        `<rect aria-hidden="true" class="pharos-ch-bar-track" x="${n(scene.barLeft)}" y="${n(row.barY)}" width="${n(trackW)}" height="${n(row.barH)}" rx="1.5"/>` +
        `<rect class="${fillToneClass(row.tone)}" x="${n(row.barX)}" y="${n(row.barY)}" width="${n(row.barW)}" height="${n(row.barH)}" rx="1.5"/>` +
        `${zeroEl}` +
        `<rect aria-hidden="true" class="pharos-ch-ring" x="${n(scene.barLeft - 3)}" y="${n(row.barY - 3)}" width="${n(trackW + 6)}" height="${n(row.barH + 6)}" rx="2"/>` +
        `<text class="pharos-ch-val" x="${n(scene.valColX)}" y="${n(row.y + 4)}" text-anchor="end">${escapeXml(row.valueText)}</text>` +
        `${extraEls}</g>`,
    );
  }

  return parts.join('');
}

// ── Canonical Table & Sources HTML renderers (for Chart / Table / Sources) ───

export function renderChartDataTable(data: ChartTableData, caption?: string): string {
  const ths = data.columns
    .map((col) => `<th${col.align === 'right' ? ' class="num"' : ''}>${escapeXml(col.label)}</th>`)
    .join('');
  const trs = data.rows
    .map((row) => {
      const tds = row
        .map((cell, ci) => {
          const align = data.columns[ci]?.align;
          return `<td${align === 'right' ? ' class="num"' : ''}>${escapeXml(cell)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  const aria = caption ? ` aria-label="${escapeXml(`${caption} data table`)}"` : '';
  return `<div class="pharos-ch-table-wrap"><table class="pharos-ch-table"${aria}><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

export function renderChartSourcesList(sources: readonly ChartSourceRef[]): string {
  const items = sources
    .map((src) => {
      const labelEl = src.fileId
        ? `<button type="button" class="pharos-ch-src-btn" data-file-id="${escapeXml(src.fileId)}">${escapeXml(src.label)}</button>`
        : `<span class="pharos-ch-src-label">${escapeXml(src.label)}</span>`;
      const noteEl = src.note
        ? `<span class="pharos-ch-src-note">${escapeXml(src.note)}</span>`
        : '';
      return `<li class="pharos-ch-src-item">${labelEl}${noteEl}</li>`;
    })
    .join('');
  return `<ul class="pharos-ch-sources">${items}</ul>`;
}

// ── Public SVG compiler ──────────────────────────────────────────────────────

export interface RenderChartOptions {
  /** Optional custom aria-label override (falls back to `spec.title` or chart type name). */
  ariaLabel?: string;
}

/**
 * Compiles a validated `TypedChartSpec` (and optional pre-computed `ChartScene`)
 * into a deterministic, responsive, dark-mode-aware, click-to-focus inline `<svg>`
 * wrapped in a horizontal-scroll container.
 */
export function renderChartSvg(
  typed: TypedChartSpec,
  options: RenderChartOptions = {},
  precomputedScene?: ChartScene,
): string {
  const scene = precomputedScene ?? layoutChart(typed);
  const ariaLabel = options.ariaLabel ?? typed.spec.title ?? chartTypeLabel(typed.type);

  let body: string;
  switch (scene.type) {
    case 'waterfall':
      body = renderWaterfall(scene);
      break;
    case 'sankey':
      body = renderSankey(scene);
      break;
    case 'quadrant':
      body = renderQuadrant(scene);
      break;
    case 'swimlane':
      body = renderSwimlane(scene);
      break;
    case 'plan-bars':
      body = renderPlanBars(scene);
      break;
    case 'dumbbell':
      body = renderDumbbell(scene);
      break;
    case 'bar':
      body = renderBar(scene);
      break;
    case 'line':
      body = renderLine(scene);
      break;
    case 'bar-table':
      body = renderBarTable(scene);
      break;
  }

  const svg =
    `<svg role="group" aria-label="${escapeXml(ariaLabel)}" data-pharos-ch="1" data-ch-type="${typed.type}" ` +
    `viewBox="0 0 ${n(scene.width)} ${n(scene.height)}" ` +
    `style="max-width:${scene.width}px;min-width:${scene.minWidth}px">` +
    `<title>${escapeXml(ariaLabel)}</title>` +
    `${body}</svg>`;

  return `<div class="pharos-ch-scroll">${svg}</div>`;
}
