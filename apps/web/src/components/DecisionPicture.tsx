import {
  compileReportMotions,
  PHAROS_DIAGRAM_STYLE,
  PHAROS_MOTION_STYLE,
  withPharosFrameStyle,
} from '@pharos/schema';

const SAFE_API_FILE_URL_RE = /^\/api\/files\/[A-Za-z0-9_%-]+\/content(?:[?#][^\s"'<>]*)?$/;

function isSafePosterSrc(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim();
  return trimmed.startsWith('data:image/') || SAFE_API_FILE_URL_RE.test(trimmed);
}

function isSafeVideoSrc(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim();
  return trimmed.startsWith('data:video/') || SAFE_API_FILE_URL_RE.test(trimmed);
}

export interface ReportMediaPreviewInfo {
  posterSrc: string | null;
  videoSrc: string | null;
  hasVideo: boolean;
  hasMotion: boolean;
}

/**
 * Inspects a visual report's HTML (read-only) for embedded `<video>` posters/sources
 * and declarative `data-pharos-motion` briefs so Library cards render video poster
 * thumbnails and quiet Video/Motion indicators cleanly.
 */
export function inspectReportMediaPreview(html: string): ReportMediaPreviewInfo {
  if (!html || typeof DOMParser === 'undefined') {
    return { posterSrc: null, videoSrc: null, hasVideo: false, hasMotion: false };
  }
  // Ignore script bodies (including PHAROS_BRIDGE_SCRIPT) so ordinary normalized reports stay on the O(1) fast path.
  const outsideScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const hasVideoHint = /<video\b/i.test(outsideScripts);
  const hasMotionHint = /\bdata-pharos-motion\b|\bdata-pharos-mo\s*=/i.test(outsideScripts);
  const hasImpulseHint =
    /\bdata-pharos-impulse\b|\bdata-(?:pharos|impulse)-poster\b|\bdata-[a-z0-9_-]*vp\s*=\s*["']desktop["']/i.test(
      outsideScripts,
    );
  if (!hasVideoHint && !hasMotionHint && !hasImpulseHint) {
    return { posterSrc: null, videoSrc: null, hasVideo: false, hasMotion: false };
  }
  let parsed: Document;
  try {
    const needsMotionCompile =
      hasMotionHint && !/\bdata-pharos-motion-compiled\s*=\s*["']?1["']?/i.test(outsideScripts);
    const source = needsMotionCompile ? compileReportMotions(html) : html;
    parsed = new DOMParser().parseFromString(source, 'text/html');
  } catch {
    return { posterSrc: null, videoSrc: null, hasVideo: false, hasMotion: false };
  }

  const videos = [...parsed.body.querySelectorAll('video')].filter(
    (v) => !v.closest('pre, code, template, textarea'),
  );
  const hasExplicitImpulse = [...parsed.body.querySelectorAll('[data-pharos-impulse]')].some(
    (el) => !el.closest('pre, code, template, textarea'),
  );
  const hasImpulsePlayerDom = [...parsed.body.querySelectorAll('button')].some((btn) => {
    if (btn.closest('pre, code, template, textarea')) return false;
    const vpAttr = [...btn.attributes].find(
      (a) => /^data-([a-z0-9_-]+)-vp$/i.test(a.name) && a.value.trim().toLowerCase() === 'desktop',
    );
    if (!vpAttr) return false;
    const mountId = vpAttr.name.slice('data-'.length, -'-vp'.length);
    const wrap = btn.closest(`[id="${mountId}_wrap"]`);
    if (!wrap || wrap.closest('pre, code, template, textarea')) return false;
    return (
      wrap.querySelector(`[id="${mountId}_stage"]`) !== null &&
      wrap.querySelector('audio') !== null
    );
  });
  const hasImpulsePlayer = hasExplicitImpulse || hasImpulsePlayerDom;
  const hasVideo = videos.length > 0 || hasImpulsePlayer;
  const hasMotion =
    parsed.body.querySelector('[data-pharos-mo="1"], figure[data-pharos-motion]') !== null;

  let posterSrc: string | null = null;
  let videoSrc: string | null = null;
  for (const vid of videos) {
    if (!posterSrc) {
      const p = vid.getAttribute('poster');
      if (isSafePosterSrc(p)) posterSrc = p.trim();
    }
    if (!videoSrc) {
      const s = vid.getAttribute('src') ?? vid.querySelector('source[src]')?.getAttribute('src');
      if (isSafeVideoSrc(s)) videoSrc = s.trim();
    }
  }
  if (!posterSrc) {
    const POSTER_ATTRS = [
      'data-pharos-poster',
      'data-impulse-poster',
      'data-mo-poster',
      'data-pharos-poster-mobile',
      'data-impulse-poster-mobile',
    ] as const;
    for (const el of parsed.body.querySelectorAll(
      '[data-pharos-poster], [data-impulse-poster], [data-mo-poster], [data-pharos-poster-mobile], [data-impulse-poster-mobile]',
    )) {
      if (el.closest('pre, code, template, textarea')) continue;
      const customPoster = POSTER_ATTRS.map((name) => el.getAttribute(name)).find(isSafePosterSrc);
      if (customPoster) {
        posterSrc = customPoster.trim();
        break;
      }
    }
  }

  return { posterSrc, videoSrc, hasVideo, hasMotion };
}

const CSP =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:;">';

/**
 * Fit rules, last in the head: the picture fills the frame whole (no cropped right part,
 * no page scroll), and the wrappers it sat in keep only what their styles match on.
 * No !important on the body background, so a light-only report keeps its white page.
 */
const PREVIEW_STYLE =
  '<style data-pharos-picture-preview="1">' +
  'html,body{margin:0!important;padding:0!important;width:100%!important;height:100%!important;max-height:100%!important;overflow:hidden!important}' +
  'body{display:flex!important;align-items:center!important;justify-content:center!important;background:transparent}' +
  '[data-pharos-pic-wrap]{display:flex!important;align-items:center!important;justify-content:center!important;width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;border-radius:0!important;box-shadow:none!important;background:transparent!important;overflow:hidden!important;position:static!important;transform:none!important;visibility:visible!important;opacity:1!important}' +
  '[data-pharos-pic-wrap]::before,[data-pharos-pic-wrap]::after{content:none!important;display:none!important}' +
  'img[data-pharos-pic],svg[data-pharos-pic]{display:block!important;width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;max-width:100%!important;max-height:100%!important;margin:0!important;padding:0!important;object-fit:contain!important}' +
  '[data-pharos-pic].pharos-mo-stage{width:100%!important;height:100%!important;min-height:0!important;padding:12px 14px!important;overflow:hidden!important}' +
  '</style>';

const SHAPES = 'path, rect, circle, ellipse, line, polyline, polygon, text';
const SIZE_PROPS = new Set([
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
]);

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Declarations of an inline style, split on semicolons outside brackets and quotes. */
function declarations(style: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  const push = (end: number) => {
    const part = style.slice(start, end);
    const colon = part.indexOf(':');
    if (colon > 0) {
      const prop = part.slice(0, colon).trim();
      const value = part.slice(colon + 1).trim();
      if (prop && value) out.push([prop, value]);
    }
  };
  for (let i = 0; i < style.length; i++) {
    const ch = style[i]!;
    if (quote) {
      if (ch === quote && style[i - 1] !== '\\') quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      push(i);
      start = i + 1;
    }
  }
  push(style.length);
  return out;
}

/** Only the custom properties (--name) of an inline style: tokens, never layout. */
function customProps(el: Element): string {
  return declarations(el.getAttribute('style') ?? '')
    .filter(([prop]) => prop.startsWith('--'))
    .map(([prop, value]) => `${prop}:${value}`)
    .join(';');
}

/** The attributes a stylesheet matches on: id, class, data-*, role (no handlers, no hidden). */
function safeAttrs(el: Element, skipClass?: (cls: string) => boolean): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    if (name === 'id' || name === 'role' || name === 'lang' || name.startsWith('data-')) {
      out.push([name, attr.value]);
    } else if (name === 'class') {
      const cls = attr.value
        .split(/\s+/)
        .filter((c) => c && !skipClass?.(c))
        .join(' ');
      if (cls) out.push(['class', cls]);
    }
  }
  const vars = customProps(el);
  if (vars) out.push(['style', vars]);
  return out;
}

function attrText(attrs: Array<[string, string]>): string {
  return attrs.map(([n, v]) => (v === '' ? ` ${n}` : ` ${n}="${escapeAttr(v)}"`)).join('');
}

function stripHandlers(root: Element): void {
  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
    }
  }
}

function findChart(parsed: Document): Element | undefined {
  return [...parsed.body.querySelectorAll('svg')].find((el) => {
    if (el.parentElement?.closest('svg')) return false;
    if (el.classList.contains('ic') || el.getAttribute('aria-hidden') === 'true') return false;
    // A drawn Pharos diagram is a chart however short (a one-row flow is under 60 high)
    const box = (el.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    if (!el.hasAttribute('data-pharos-dg') && box.length === 4 && (box[2]! < 120 || box[3]! < 60)) {
      return false;
    }
    // Charts drawn later by a script are empty here
    return el.querySelector(SHAPES) !== null;
  });
}

/**
 * The report's first picture (an SVG chart or an embedded image), as a page of its own
 * with the report's styles, the Pharos report kit and no scripts. Diagrams written as
 * data are drawn first; the picture keeps the wrappers its styles hang on, so shapes keep
 * their colours instead of turning black. Returns null when the report has none.
 */
export function reportPictureDoc(html: string, theme: 'light' | 'dark'): string | null {
  if (typeof DOMParser === 'undefined') return null;
  let parsed: Document;
  try {
    parsed = new DOMParser().parseFromString(withPharosFrameStyle(html), 'text/html');
  } catch {
    return null;
  }
  for (const script of parsed.querySelectorAll('script')) script.remove();

  const svg = findChart(parsed);
  const img = [...parsed.body.querySelectorAll('img')].find((el) =>
    (el.getAttribute('src') ?? '').startsWith('data:image/'),
  );
  const motionStage = parsed.body.querySelector('.pharos-mo-stage');
  const picture = svg ?? img ?? motionStage;
  if (!picture) return null;

  if (svg) {
    // The whole chart fits its box, however wide (no cropped right part)
    const w = parseFloat(svg.getAttribute('width') ?? '');
    const h = parseFloat(svg.getAttribute('height') ?? '');
    if (!svg.getAttribute('viewBox') && w > 0 && h > 0)
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  } else if (picture === motionStage) {
    // Preview iframes enforce `img-src data:`; strip API-backed scene images so thumbnails never show broken icons.
    for (const sceneImg of [...picture.querySelectorAll('img')]) {
      if (!(sceneImg.getAttribute('src') ?? '').startsWith('data:image/')) {
        const wrap = sceneImg.closest('.pharos-mo-img-wrap');
        sceneImg.remove();
        if (wrap && wrap.children.length === 0) wrap.remove();
      }
    }
  }
  const inline = picture.getAttribute('style');
  if (inline !== null) {
    const kept = declarations(inline).filter(([prop]) => !SIZE_PROPS.has(prop.toLowerCase()));
    if (kept.length) picture.setAttribute('style', kept.map(([p, v]) => `${p}:${v}`).join(';'));
    else picture.removeAttribute('style');
  }
  stripHandlers(picture);
  picture.setAttribute('data-pharos-pic', '1');

  // Report styles in page order, wherever they sit (fragments keep them in the body)
  const styleEls = [...parsed.querySelectorAll('style')].filter((s) => !picture.contains(s));
  const styles = styleEls.map((s) => s.outerHTML);
  // A diagram already drawn but without its stylesheet still needs it
  const hasDiagram = parsed.querySelector('.pharos-dg, svg[data-pharos-dg]') !== null;
  const hasDiagramStyle = parsed.querySelector('style[data-pharos-diagram-style]') !== null;
  if (hasDiagram && !hasDiagramStyle) {
    const base = styleEls.findIndex((s) => s.hasAttribute('data-pharos-editorial'));
    styles.splice(base + 1, 0, PHAROS_DIAGRAM_STYLE);
  }
  const hasMotion = parsed.querySelector('.pharos-mo, [data-pharos-mo="1"]') !== null;
  const hasMotionStyle = parsed.querySelector('style[data-pharos-motion-style]') !== null;
  if (hasMotion && !hasMotionStyle) {
    const base = styleEls.findIndex((s) => s.hasAttribute('data-pharos-editorial'));
    styles.splice(base + 1, 0, PHAROS_MOTION_STYLE);
  }

  // The wrappers between the body and the picture, outermost first
  const chain: Element[] = [];
  for (let el = picture.parentElement; el && el !== parsed.body; el = el.parentElement) {
    if (el === parsed.documentElement || el === parsed.head) break;
    chain.unshift(el);
  }
  let open = '';
  let close = '';
  for (const el of chain) {
    const tag = el.localName;
    const attrs = safeAttrs(el);
    if (tag === 'details') attrs.push(['open', '']);
    attrs.push(['data-pharos-pic-wrap', '1']);
    open += `<${tag}${attrText(attrs)}>`;
    close = `</${tag}>${close}`;
  }

  const htmlAttrs = safeAttrs(parsed.documentElement, (c) => c === 'dark');
  const htmlClass = htmlAttrs.find(([n]) => n === 'class');
  if (theme === 'dark') {
    if (htmlClass) htmlClass[1] = `${htmlClass[1]} dark`;
    else htmlAttrs.unshift(['class', 'dark']);
  } else if (!htmlClass) htmlAttrs.unshift(['class', '']);
  const htmlOpen = `<html${htmlAttrs.map(([n, v]) => ` ${n}="${escapeAttr(v)}"`).join('')}>`;
  const bodyOpen = `<body${attrText(safeAttrs(parsed.body))}>`;

  return `<!doctype html>${htmlOpen}<head><meta charset="utf-8">${CSP}${styles.join('')}${PREVIEW_STYLE}</head>${bodyOpen}${open}${picture.outerHTML}${close}</body></html>`;
}
