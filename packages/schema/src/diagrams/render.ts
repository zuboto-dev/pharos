import {
  DIAGRAM_MIN_SCALE,
  TEXT,
  diagramFocusEdges,
  focusSets,
  layoutDiagram,
  type DiagramBox,
  type DiagramLine,
  type DiagramScene,
  type DiagramScreen,
} from './layout.js';
import type { DiagramType, SystemKind, TypedDiagramSpec } from './schema.js';

export const PHAROS_DIAGRAM_STYLE_MARKER = 'data-pharos-diagram-style="1"';

/**
 * Zero-specificity Swiss diagram stylesheet injected once when a report contains
 * compiled `<figure data-pharos-diagram="...">` blocks.
 *
 * Inherits all colour and type tokens from `.pharos-editorial`, provides full `html.dark`
 * parity, uses only 400/600/700 weights, 0–2 px corners, 1 accent colour, and styles
 * lightweight click-to-focus path highlighting.
 */
export const PHAROS_DIAGRAM_STYLE = `<style ${PHAROS_DIAGRAM_STYLE_MARKER}>
:where(.pharos-dg){
  --dg-bg:#ffffff;
  --dg-surface:#ffffff;
  --dg-subtle:var(--tint,#f2f2f2);
  --dg-frame:transparent;
  --dg-ink:var(--ink,#111111);
  --dg-mute:var(--mute,#555555);
  --dg-faint:var(--faint,#666666);
  --dg-rule:var(--rule,#e5e5e5);
  --dg-border:var(--rule-strong,#cccccc);
  --dg-line:var(--mute,#555555);
  --dg-accent:var(--accent,#0047ff);
  --dg-warn:var(--slip,#b54700);
  --dg-danger:var(--danger,#c4161c);
  --dg-ok:var(--ok,#333333);
  --dg-sans:var(--sans,"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif);
  --dg-mono:var(--mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
  margin:18px 0 10px;
}
:where(html.dark .pharos-dg){
  --dg-bg:#0a0a0a;
  --dg-surface:#141414;
  --dg-subtle:var(--tint,#1c1c1c);
  --dg-frame:transparent;
  --dg-ink:var(--ink,#ededed);
  --dg-mute:var(--mute,#a3a3a3);
  --dg-faint:var(--faint,#939393);
  --dg-rule:var(--rule,#2a2a2a);
  --dg-border:var(--rule-strong,#3d3d3d);
  --dg-line:var(--mute,#a3a3a3);
  --dg-accent:var(--accent,#6b9bff);
  --dg-warn:var(--slip,#ff9640);
  --dg-danger:var(--danger,#ff7070);
  --dg-ok:var(--ok,#d4d4d4);
}
:where(.pharos-dg .pharos-dg-scroll){overflow-x:auto;max-width:100%;padding:2px 0}
:where(.pharos-dg svg[data-pharos-dg]){display:block;width:100%;height:auto;font-family:var(--dg-sans);color:var(--dg-ink)}
:where(.pharos-dg .pharos-dg-frame){fill:var(--dg-frame);stroke:var(--dg-border);stroke-width:1;stroke-dasharray:4 3}
:where(.pharos-dg .pharos-dg-frame-label){fill:var(--dg-mute);font-size:11.5px;font-weight:600}
:where(.pharos-dg .pharos-dg-lifeline){fill:none;stroke:var(--dg-border);stroke-width:1;stroke-dasharray:3 4}
:where(.pharos-dg .pharos-dg-path){fill:none;stroke:var(--dg-line);stroke-width:1.5}
:where(.pharos-dg .pharos-dg-arrow){fill:var(--dg-line);stroke:var(--dg-line);stroke-width:1;stroke-linejoin:round}
:where(.pharos-dg .pharos-dg-arrow-open){fill:none;stroke:var(--dg-line);stroke-width:1.5;stroke-linejoin:round}
:where(.pharos-dg .pharos-dg-label-bg){fill:var(--dg-bg)}
:where(.pharos-dg .pharos-dg-edge-label){fill:var(--dg-mute);font-size:11.5px;font-weight:400}
:where(.pharos-dg .pharos-dg-shape){fill:var(--dg-surface);stroke:var(--dg-border);stroke-width:1.25}
:where(.pharos-dg .pharos-dg-shape-subtle){fill:var(--dg-subtle);stroke:var(--dg-border);stroke-width:1.25}
:where(.pharos-dg .pharos-dg-shape-accent){stroke:var(--dg-accent);stroke-width:2}
:where(.pharos-dg .pharos-dg-shape-danger){stroke:var(--dg-danger);stroke-width:2}
:where(.pharos-dg .pharos-dg-shape-strong){stroke:var(--dg-ink);stroke-width:1.75}
:where(.pharos-dg .pharos-dg-inner){fill:none;stroke:var(--dg-border);stroke-width:1}
:where(.pharos-dg .pharos-dg-inner-accent){fill:none;stroke:var(--dg-accent);stroke-width:1.25}
:where(.pharos-dg .pharos-dg-table-head){fill:var(--dg-subtle)}
:where(.pharos-dg .pharos-dg-table-rule){fill:none;stroke:var(--dg-border);stroke-width:1}
:where(.pharos-dg .pharos-dg-title){fill:var(--dg-ink);font-size:13px;font-weight:600}
:where(.pharos-dg .pharos-dg-title-regular){fill:var(--dg-ink);font-size:13px;font-weight:400}
:where(.pharos-dg .pharos-dg-title-bold){fill:var(--dg-ink);font-size:13px;font-weight:700}
:where(.pharos-dg .pharos-dg-detail){fill:var(--dg-mute);font-size:11.5px;font-weight:400}
:where(.pharos-dg .pharos-dg-mono){fill:var(--dg-ink);font-family:var(--dg-mono);font-size:12px;font-weight:400}
:where(.pharos-dg .pharos-dg-mono-mute){fill:var(--dg-mute);font-family:var(--dg-mono);font-size:11px;font-weight:400}
:where(.pharos-dg .pharos-dg-pk){fill:var(--dg-accent);font-size:10px;font-weight:700}
:where(.pharos-dg .pharos-dg-fk){fill:var(--dg-mute);font-size:10px;font-weight:600}
:where(.pharos-dg .pharos-dg-now){fill:var(--dg-accent);font-size:10.5px;font-weight:600}
:where(.pharos-dg .pharos-dg-dot){fill:var(--dg-mute)}
:where(.pharos-dg .pharos-dg-dot-accent){fill:var(--dg-accent)}
:where(.pharos-dg .pharos-dg-icon){fill:none;stroke:var(--dg-mute);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
:where(.pharos-dg .pharos-dg-icon-accent){fill:none;stroke:var(--dg-accent);stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
:where(.pharos-dg .pharos-dg-icon-danger){fill:none;stroke:var(--dg-danger);stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
:where(.pharos-dg .pharos-dg-screen-chrome){fill:var(--dg-subtle);stroke:var(--dg-border);stroke-width:1.5}
:where(.pharos-dg .pharos-dg-screen-viewport){fill:var(--dg-surface)}
:where(.pharos-dg .pharos-dg-screen-bar){fill:var(--dg-border)}
:where(.pharos-dg .pharos-dg-screen-wire){fill:var(--dg-subtle)}
:where(.pharos-dg .pharos-dg-note-bg){fill:var(--dg-subtle);stroke:var(--dg-rule);stroke-width:1}
:where(.pharos-dg .pharos-dg-note-text){fill:var(--dg-mute);font-size:11.5px;font-weight:400}
:where(.pharos-dg .pharos-dg-node){cursor:pointer;outline:none}
:where(.pharos-dg .pharos-dg-ring){fill:none;stroke:var(--dg-accent);stroke-width:2;opacity:0;pointer-events:none}
:where(.pharos-dg .pharos-dg-node:focus-visible .pharos-dg-ring){opacity:1}
:where(.pharos-dg .pharos-dg-node:hover .pharos-dg-shape,.pharos-dg .pharos-dg-node:hover .pharos-dg-shape-subtle,.pharos-dg .pharos-dg-node:hover .pharos-dg-inner){stroke:var(--dg-ink)}
:where(.pharos-dg .pharos-dg-node:hover .pharos-dg-screen-chrome){stroke:var(--dg-ink)}
:where(.pharos-dg .pharos-dg-node[data-dg-selected="1"] .pharos-dg-shape,.pharos-dg .pharos-dg-node[data-dg-selected="1"] .pharos-dg-shape-subtle,.pharos-dg .pharos-dg-node[data-dg-selected="1"] .pharos-dg-screen-chrome){stroke:var(--dg-accent);stroke-width:2.25}
:where(.pharos-dg .pharos-dg-node[data-dg-selected="1"] .pharos-dg-inner){stroke:var(--dg-accent)}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-node[data-dg-dim="1"]){opacity:.28}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-edge[data-dg-dim="1"]){opacity:.22}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-note[data-dg-dim="1"]){opacity:.22}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-edge[data-dg-bright="1"] .pharos-dg-path){stroke:var(--dg-accent)}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-edge[data-dg-bright="1"] .pharos-dg-arrow){stroke:var(--dg-accent);fill:var(--dg-accent)}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-edge[data-dg-bright="1"] .pharos-dg-arrow-open){stroke:var(--dg-accent);fill:none}
:where(.pharos-dg svg[data-dg-focus] .pharos-dg-edge[data-dg-bright="1"] .pharos-dg-edge-label){fill:var(--dg-ink);font-weight:600}
@media (prefers-reduced-motion:no-preference){
  :where(.pharos-dg .pharos-dg-node,.pharos-dg .pharos-dg-edge,.pharos-dg .pharos-dg-note){transition:opacity 150ms ease}
}
</style>`;

const DEFAULT_ARIA_LABEL: Record<DiagramType, string> = {
  flow: 'Flow diagram',
  sequence: 'Sequence diagram',
  schema: 'Schema diagram',
  state: 'State diagram',
  systems: 'Systems map',
  tree: 'Decision tree',
  ideas: 'Idea map',
  screens: 'Screen flow',
};

const FOCUS_HINT = 'Click to focus connected path; press again or Escape to reset.';

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function n(v: number): string {
  return String(Math.round(v * 10) / 10);
}

// ── Inline pure-SVG icons (zero external dependencies, rx <= 2) ──────────────

function renderSystemIcon(kind: SystemKind, x: number, y: number): string {
  const tx = n(x);
  const ty = n(y);
  let body: string;
  switch (kind) {
    case 'laptop':
      body =
        '<rect x="3" y="4" width="14" height="9" rx="1"/><line x1="1" y1="15" x2="19" y2="15"/>';
      break;
    case 'desktop':
      body =
        '<rect x="2" y="3" width="16" height="10" rx="1"/><line x1="10" y1="13" x2="10" y2="16.5"/><line x1="6" y1="16.5" x2="14" y2="16.5"/>';
      break;
    case 'server':
      body =
        '<rect x="3" y="3" width="14" height="6" rx="1"/><rect x="3" y="11" width="14" height="6" rx="1"/><circle cx="6.5" cy="6" r="0.8"/><circle cx="6.5" cy="14" r="0.8"/>';
      break;
    case 'cloud':
      body =
        '<path d="M5.5,15 H14.5 A3.5,3.5 0 0 0 15,8.1 A4.8,4.8 0 0 0 5.6,7.4 A3.5,3.5 0 0 0 5.5,15 Z"/>';
      break;
    case 'database':
      body =
        '<ellipse cx="10" cy="5" rx="6" ry="2.2"/><path d="M4,5 V15 A6,2.2 0 0 0 16,15 V5"/><path d="M4,10 A6,2.2 0 0 0 16,10"/>';
      break;
    case 'queue':
      body =
        '<rect x="3" y="3.5" width="14" height="3.2" rx="1"/><rect x="3" y="8.4" width="14" height="3.2" rx="1"/><rect x="3" y="13.3" width="14" height="3.2" rx="1"/>';
      break;
    case 'browser':
      body =
        '<rect x="2" y="3.5" width="16" height="13" rx="1"/><line x1="2" y1="7.5" x2="18" y2="7.5"/><circle cx="5" cy="5.5" r="0.7"/><circle cx="7.8" cy="5.5" r="0.7"/>';
      break;
    case 'phone':
      body =
        '<rect x="5.5" y="2.5" width="9" height="15" rx="2"/><line x1="8.5" y1="14.8" x2="11.5" y2="14.8"/>';
      break;
    case 'person':
      body =
        '<circle cx="10" cy="6.5" r="3"/><path d="M4,16.5 C4,13.2 6.7,11.5 10,11.5 C13.3,11.5 16,13.2 16,16.5"/>';
      break;
  }
  return `<g aria-hidden="true" class="pharos-dg-icon" transform="translate(${tx} ${ty})">${body}</g>`;
}

function renderOutcomeIcon(tone: 'good' | 'bad', x: number, y: number): string {
  const tx = n(x);
  const ty = n(y);
  if (tone === 'good') {
    return `<g aria-hidden="true" class="pharos-dg-icon-accent" transform="translate(${tx} ${ty})"><circle cx="8" cy="8" r="6.2"/><path d="M5.2,8.2 L7.2,10.2 L11,6.2"/></g>`;
  }
  return `<g aria-hidden="true" class="pharos-dg-icon-danger" transform="translate(${tx} ${ty})"><path d="M8,2.2 L14.5,13.5 H1.5 Z"/><line x1="8" y1="6.4" x2="8" y2="9.8"/><circle cx="8" cy="11.8" r="0.6"/></g>`;
}

// ── Shape renderers (Swiss 0–4 px corners max; never rx > 4) ─────────────────

function boxShapeClass(box: DiagramBox): string {
  const base =
    box.level === 0 || box.shape === 'decision' || box.shape === 'terminal' || box.shape === 'actor'
      ? 'pharos-dg-shape-subtle'
      : 'pharos-dg-shape';
  if (box.current) return `${base} pharos-dg-shape-accent`;
  if (box.tone === 'good') return `${base} pharos-dg-shape-accent`;
  if (box.tone === 'bad') return `${base} pharos-dg-shape-danger`;
  if (box.level === 0) return `${base} pharos-dg-shape-strong`;
  if (box.level === 1) return `${base} pharos-dg-shape-accent`;
  return base;
}

function renderBoxShape(box: DiagramBox): string {
  const { x, y, w, h } = box;
  const cls = boxShapeClass(box);

  switch (box.shape) {
    case 'state':
      if (box.state === 'start') {
        const dotCls = box.current ? 'pharos-dg-dot-accent' : 'pharos-dg-dot';
        return (
          `<rect class="${cls}" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="4"/>` +
          `<circle aria-hidden="true" class="${dotCls}" cx="${n(x + 13)}" cy="${n(y + h / 2)}" r="3.5"/>`
        );
      }
      if (box.state === 'end') {
        const innerStroke = box.current ? 'pharos-dg-inner-accent' : 'pharos-dg-inner';
        return (
          `<rect class="${cls}" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="4"/>` +
          `<rect aria-hidden="true" class="${innerStroke}" x="${n(x + 3)}" y="${n(y + 3)}" width="${n(w - 6)}" height="${n(h - 6)}" rx="2"/>`
        );
      }
      return `<rect class="${cls}" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="2"/>`;

    case 'decision': {
      const cut = Math.min(16, h / 2);
      const pts = `${n(x + cut)},${n(y)} ${n(x + w - cut)},${n(y)} ${n(x + w)},${n(y + h / 2)} ${n(x + w - cut)},${n(y + h)} ${n(x + cut)},${n(y + h)} ${n(x)},${n(y + h / 2)}`;
      return `<polygon class="${cls}" points="${pts}"/>`;
    }

    case 'data': {
      const r = w / 2;
      const d = `M${n(x)},${n(y + 7)} A${n(r)},7 0 0 1 ${n(x + w)},${n(y + 7)} V${n(y + h - 7)} A${n(r)},7 0 0 1 ${n(x)},${n(y + h - 7)} Z M${n(x)},${n(y + 7)} A${n(r)},7 0 0 0 ${n(x + w)},${n(y + 7)}`;
      return `<path class="${cls}" d="${d}"/>`;
    }

    case 'terminal':
      return `<rect class="${cls}" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="4"/>`;

    default:
      return `<rect class="${cls}" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="2"/>`;
  }
}

function renderScreenChrome(box: DiagramBox, screen: DiagramScreen, clipId: string): string {
  const { x, y } = box;
  const { w, h, shot } = screen;
  const phone = screen.frame === 'phone';
  const parts: string[] = [];

  parts.push(
    `<rect class="pharos-dg-screen-chrome" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${phone ? 4 : 2}"/>`,
  );

  if (phone) {
    parts.push(
      `<rect aria-hidden="true" class="pharos-dg-screen-bar" x="${n(x + w / 2 - 12)}" y="${n(y + 5)}" width="24" height="3.5" rx="1"/>`,
    );
  } else {
    for (let i = 0; i < 3; i++) {
      parts.push(
        `<circle aria-hidden="true" class="pharos-dg-screen-bar" cx="${n(x + 11 + i * 9)}" cy="${n(y + 10)}" r="2"/>`,
      );
    }
  }

  parts.push(
    `<rect class="pharos-dg-screen-viewport" x="${n(x + shot.x)}" y="${n(y + shot.y)}" width="${n(shot.w)}" height="${n(shot.h)}" rx="${phone ? 2 : 1}"/>`,
  );

  if (screen.figure) {
    const cleanSrc = screen.figure.src.replace(/\s+/g, '');
    parts.push(
      `<clipPath id="${clipId}"><rect x="${n(x + shot.x)}" y="${n(y + shot.y)}" width="${n(shot.w)}" height="${n(shot.h)}" rx="${phone ? 2 : 1}"/></clipPath>`,
      `<image href="${escapeXml(cleanSrc)}" x="${n(x + shot.x)}" y="${n(y + shot.y)}" width="${n(shot.w)}" height="${n(shot.h)}" preserveAspectRatio="xMidYMin slice" clip-path="url(#${clipId})"><title>${escapeXml(screen.figure.alt)}</title></image>`,
    );
  } else {
    parts.push(
      `<g aria-hidden="true" class="pharos-dg-screen-wire">` +
        `<rect x="${n(x + shot.x + 8)}" y="${n(y + shot.y + 10)}" width="${n(shot.w * 0.55)}" height="6" rx="1"/>` +
        `<rect x="${n(x + shot.x + 8)}" y="${n(y + shot.y + 24)}" width="${n(shot.w - 16)}" height="5" rx="1"/>` +
        `<rect x="${n(x + shot.x + 8)}" y="${n(y + shot.y + 35)}" width="${n(shot.w * 0.7)}" height="5" rx="1"/>` +
        `</g>`,
    );
  }
  return parts.join('');
}

function renderTableBody(box: DiagramBox): string {
  const head = 30 + (box.label.length - 1) * 17;
  const parts: string[] = [];
  parts.push(
    `<path aria-hidden="true" class="pharos-dg-table-head" d="M${n(box.x)},${n(box.y + head)} V${n(box.y + 2)} A2,2 0 0 1 ${n(box.x + 2)},${n(box.y)} H${n(box.x + box.w - 2)} A2,2 0 0 1 ${n(box.x + box.w)},${n(box.y + 2)} V${n(box.y + head)} Z"/>`,
    `<path aria-hidden="true" class="pharos-dg-table-rule" d="M${n(box.x)},${n(box.y + head)} H${n(box.x + box.w)}"/>`,
  );
  box.label.forEach((line, i) => {
    parts.push(
      `<text class="pharos-dg-title" x="${n(box.x + 10)}" y="${n(box.y + 20 + i * 17)}">${escapeXml(line)}</text>`,
    );
  });
  for (const row of box.rows ?? []) {
    const rowParts: string[] = [];
    if (row.key) {
      rowParts.push(
        `<text class="${row.key === 'primary' ? 'pharos-dg-pk' : 'pharos-dg-fk'}" x="${n(box.x + 10)}" y="${n(box.y + row.y + 3.5)}">${row.key === 'primary' ? 'PK' : 'FK'}</text>`,
      );
    }
    rowParts.push(
      `<text class="pharos-dg-mono" x="${n(box.x + 34)}" y="${n(box.y + row.y + 4)}">${escapeXml(row.name)}</text>`,
    );
    if (row.type) {
      rowParts.push(
        `<text class="pharos-dg-mono-mute" x="${n(box.x + box.w - 10)}" y="${n(box.y + row.y + 4)}" text-anchor="end">${escapeXml(row.type)}</text>`,
      );
    }
    parts.push(`<g>${rowParts.join('')}</g>`);
  }
  return parts.join('');
}

function renderBoxText(box: DiagramBox): string {
  const lines = box.label.length * 17 + (box.detail.length ? box.detail.length * 15 + 3 : 0);
  const left = box.textLeft ?? 0;
  const above = box.textTop ?? 0;
  const cx = box.x + left + (box.w - left) / 2;
  const top = box.y + above + (box.h - above - lines) / 2;
  const titleCls =
    box.level === 0
      ? 'pharos-dg-title-bold'
      : box.level !== undefined && box.level > 1
        ? 'pharos-dg-title-regular'
        : 'pharos-dg-title';

  const parts: string[] = [];
  if (box.current) {
    parts.push(
      `<text class="pharos-dg-now" x="${n(cx)}" y="${n(box.y + 17)}" text-anchor="middle">&#9679; now</text>`,
    );
  }
  box.label.forEach((line, i) => {
    parts.push(
      `<text class="${titleCls}" x="${n(cx)}" y="${n(top + 13 + i * 17)}" text-anchor="middle">${escapeXml(line)}</text>`,
    );
  });
  box.detail.forEach((line, i) => {
    parts.push(
      `<text class="pharos-dg-detail" x="${n(cx)}" y="${n(top + box.label.length * 17 + 15 + i * 15)}" text-anchor="middle">${escapeXml(line)}</text>`,
    );
  });
  return parts.join('');
}

function renderLine(line: DiagramLine, edgeIndex: number | null): string {
  if (line.kind === 'lifeline') {
    return `<path aria-hidden="true" class="pharos-dg-lifeline" d="${line.d}"/>`;
  }
  const parts: string[] = [];
  const dashAttr = line.dashed ? ' stroke-dasharray="5 4"' : '';
  parts.push(`<path aria-hidden="true" class="pharos-dg-path" d="${line.d}"${dashAttr}/>`);

  for (const end of [line.head, line.tail]) {
    if (!end) continue;
    const arrowCls = end.open ? 'pharos-dg-arrow-open' : 'pharos-dg-arrow';
    const d = end.open ? 'M-8,-4.5 L0,0 L-8,4.5' : 'M-8,-4.5 L0,0 L-8,4.5 Z';
    parts.push(
      `<path aria-hidden="true" class="${arrowCls}" transform="translate(${n(end.x)} ${n(end.y)}) rotate(${n(end.angle)})" d="${d}"/>`,
    );
  }

  if (line.label) {
    const { x, y, w, h, lines } = line.label;
    parts.push(
      `<rect aria-hidden="true" class="pharos-dg-label-bg" x="${n(x - w / 2)}" y="${n(y - h / 2)}" width="${n(w)}" height="${n(h)}" rx="2"/>`,
    );
    lines.forEach((text, i) => {
      parts.push(
        `<text class="pharos-dg-edge-label" x="${n(x)}" y="${n(y - h / 2 + 11.5 + i * 14)}" text-anchor="middle">${escapeXml(text)}</text>`,
      );
    });
  }

  const idxAttr = edgeIndex !== null ? ` data-dg-edge="${edgeIndex}"` : '';
  const seriesAttr = line.series !== undefined ? ` data-dg-series="${line.series}"` : '';
  return `<g class="pharos-dg-edge"${idxAttr}${seriesAttr}>${parts.join('')}</g>`;
}

export interface RenderDiagramOptions {
  /** Unique index within the report (used to namespace `<clipPath>` IDs deterministically). */
  diagramIndex?: number;
  /** Optional custom aria-label override (falls back to `spec.title` or diagram type name). */
  ariaLabel?: string;
}

/**
 * Compiles a validated `TypedDiagramSpec` (and optional pre-computed `DiagramScene`)
 * into a deterministic, responsive, dark-mode-aware, click-to-focus inline `<svg>` string
 * wrapped in a horizontal-scroll container.
 */
export function renderDiagramSvg(
  typed: TypedDiagramSpec,
  options: RenderDiagramOptions = {},
  precomputedScene?: DiagramScene,
): string {
  const scene = precomputedScene ?? layoutDiagram(typed);
  const diagramIndex = options.diagramIndex ?? 0;
  const ariaLabel = options.ariaLabel ?? typed.spec.title ?? DEFAULT_ARIA_LABEL[typed.type];

  const boxKeys = scene.boxes.map((b) => b.key);
  const boxIndexByKey = new Map(boxKeys.map((k, i) => [k, i]));
  const focusEdges = diagramFocusEdges(typed);
  const edgeIndexByKey = new Map<string, number>();
  let edgeCounter = 0;
  for (const line of scene.lines) {
    if (line.kind === 'edge') {
      edgeIndexByKey.set(line.key, edgeCounter++);
    }
  }

  const directOnly = typed.type === 'sequence';
  const minW = Math.ceil(scene.width * DIAGRAM_MIN_SCALE);

  const parts: string[] = [];

  // 1. Frames (groups / zones)
  for (const frame of scene.frames) {
    parts.push(
      `<g class="pharos-dg-frame-group">` +
        `<rect class="pharos-dg-frame" x="${n(frame.x)}" y="${n(frame.y)}" width="${n(frame.w)}" height="${n(frame.h)}" rx="2"/>` +
        `<text class="pharos-dg-frame-label" x="${n(frame.x + 10)}" y="${n(frame.y + 15)}">${escapeXml(frame.label)}</text>` +
        `</g>`,
    );
  }

  // 2. Lines (lifelines & edges)
  for (const line of scene.lines) {
    const idx = line.kind === 'edge' ? (edgeIndexByKey.get(line.key) ?? null) : null;
    parts.push(renderLine(line, idx));
  }

  // 3. Boxes (interactive click-to-focus nodes)
  scene.boxes.forEach((box, boxIdx) => {
    const bright = focusSets(boxKeys, focusEdges, box.key, directOnly);
    const reachNodes = [...bright.boxes]
      .map((k) => boxIndexByKey.get(k))
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b)
      .join(',');
    const reachEdges = [...bright.edges]
      .map((k) => edgeIndexByKey.get(k))
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b)
      .join(',');

    const labelText = box.label.join(' ');
    const levelAttr = box.level !== undefined ? ` data-dg-level="${box.level}"` : '';
    const seriesAttr = box.series !== undefined ? ` data-dg-series="${box.series}"` : '';
    const bodyParts: string[] = [];
    bodyParts.push(`<title>${escapeXml(`${labelText} — ${FOCUS_HINT}`)}</title>`);

    if (box.screen) {
      const clipId = `pharos-dg-clip-${diagramIndex}-${boxIdx}`;
      bodyParts.push(renderScreenChrome(box, box.screen, clipId));
    } else {
      bodyParts.push(renderBoxShape(box));
      if (box.system) {
        bodyParts.push(renderSystemIcon(box.system, box.x + box.w / 2 - 10, box.y + 9));
      } else if (box.tone === 'good' || box.tone === 'bad') {
        bodyParts.push(renderOutcomeIcon(box.tone, box.x + 11, box.y + box.h / 2 - 8));
      }
    }

    if (box.shape === 'table') {
      bodyParts.push(renderTableBody(box));
    } else {
      bodyParts.push(renderBoxText(box));
    }

    // Keyboard focus ring inside the scene margin
    bodyParts.push(
      `<rect aria-hidden="true" class="pharos-dg-ring" x="${n(box.x - 3)}" y="${n(box.y - 3)}" width="${n(box.w + 6)}" height="${n(box.h + 6)}" rx="2"/>`,
    );

    parts.push(
      `<g class="pharos-dg-node" role="button" tabindex="0" aria-pressed="false" aria-label="${escapeXml(labelText)}" data-dg-node="${boxIdx}" data-dg-reach-nodes="${reachNodes}" data-dg-reach-edges="${reachEdges}"${levelAttr}${seriesAttr}>${bodyParts.join('')}</g>`,
    );
  });

  // 4. Notes (sequence step notes)
  for (const note of scene.notes) {
    const noteEdgeIdx = edgeIndexByKey.get(note.key);
    const noteEdgeAttr = noteEdgeIdx !== undefined ? ` data-dg-note-edge="${noteEdgeIdx}"` : '';
    const textEls = note.lines
      .map(
        (text, i) =>
          `<text class="pharos-dg-note-text" x="${n(note.x + 8)}" y="${n(note.y + 15 + i * 15)}" font-size="${TEXT.detail}">${escapeXml(text)}</text>`,
      )
      .join('');
    parts.push(
      `<g class="pharos-dg-note"${noteEdgeAttr}>` +
        `<rect class="pharos-dg-note-bg" x="${n(note.x)}" y="${n(note.y)}" width="${n(note.w)}" height="${n(note.h)}" rx="2"/>` +
        `${textEls}</g>`,
    );
  }

  const svg =
    `<svg role="group" aria-label="${escapeXml(ariaLabel)}" data-pharos-dg="1" data-dg-type="${typed.type}" ` +
    `viewBox="${n(scene.x)} ${n(scene.y)} ${n(scene.width)} ${n(scene.height)}" ` +
    `style="max-width:${scene.width}px;min-width:${minW}px">` +
    `${parts.join('')}</svg>`;

  return `<div class="pharos-dg-scroll">${svg}</div>`;
}
