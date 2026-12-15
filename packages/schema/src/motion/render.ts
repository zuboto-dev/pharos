import { escapeXml } from '../declarative-html.js';
import type {
  MotionAspect,
  MotionScene,
  MotionSceneKind,
  MotionTone,
  MotionType,
  TypedMotionSpec,
} from './schema.js';

export const PHAROS_MOTION_STYLE_MARKER = 'data-pharos-motion-style="1"';

/**
 * Zero-specificity Swiss Motion Brief stylesheet injected once when a report contains
 * compiled `<figure data-pharos-motion="...">` blocks.
 *
 * Inherits all tokens from `.pharos-editorial`, maintains full `html.dark` parity,
 * respects `prefers-reduced-motion: reduce`, keeps 0–2 px corners and hairline rules,
 * and renders Scene 1 cleanly even when JS is disabled (e.g. Library thumbnail iframes).
 */
export const PHAROS_MOTION_STYLE = `<style ${PHAROS_MOTION_STYLE_MARKER}>
:where(.pharos-mo){
  --mo-bg:#ffffff;
  --mo-surface:#fafafa;
  --mo-subtle:var(--tint,#f2f2f2);
  --mo-ink:var(--ink,#111111);
  --mo-mute:var(--mute,#555555);
  --mo-faint:var(--faint,#666666);
  --mo-rule:var(--rule,#e5e5e5);
  --mo-border:var(--rule-strong,#cccccc);
  --mo-accent:var(--accent,#0047ff);
  --mo-accent-soft:var(--accent-soft,#ebebeb);
  --mo-warn:var(--slip,#b54700);
  --mo-danger:var(--danger,#c4161c);
  --mo-ok:var(--ok,#333333);
  --mo-sans:var(--sans,"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif);
  --mo-mono:var(--mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
  margin:18px 0 12px;
  font-family:var(--mo-sans);
  color:var(--mo-ink);
}
:where(html.dark .pharos-mo){
  --mo-bg:#0d0d0d;
  --mo-surface:#141414;
  --mo-subtle:var(--tint,#1c1c1c);
  --mo-ink:var(--ink,#ededed);
  --mo-mute:var(--mute,#a3a3a3);
  --mo-faint:var(--faint,#939393);
  --mo-rule:var(--rule,#2a2a2a);
  --mo-border:var(--rule-strong,#3d3d3d);
  --mo-accent:var(--accent,#6b9bff);
  --mo-accent-soft:var(--accent-soft,#262626);
  --mo-warn:var(--slip,#ff9640);
  --mo-danger:var(--danger,#ff7070);
  --mo-ok:var(--ok,#d4d4d4);
}
:where(.pharos-mo-shell){border:1px solid var(--mo-border);border-radius:2px;background:var(--mo-bg);overflow:hidden;container-type:inline-size}
:where(.pharos-mo-head){display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:10px 16px;border-bottom:1px solid var(--mo-rule);background:var(--mo-surface)}
:where(.pharos-mo-title){font-size:13px;font-weight:600;color:var(--mo-ink);line-height:1.35}
:where(.pharos-mo-sub){font-size:12px;color:var(--mo-mute);margin-left:8px}
:where(.pharos-mo-counter){font-size:12px;font-weight:600;color:var(--mo-faint);font-variant-numeric:tabular-nums;white-space:nowrap}
:where(.pharos-mo-stage){position:relative;display:flex;flex-direction:column;justify-content:center;min-height:280px;padding:26px 28px 22px;background:var(--mo-bg);outline:none}
:where(.pharos-mo-stage[data-mo-aspect="16:9"]){aspect-ratio:16/9}
:where(.pharos-mo-stage[data-mo-aspect="4:3"]){aspect-ratio:4/3}
:where(.pharos-mo-stage[data-mo-aspect="16:10"]){aspect-ratio:16/10}
:where(.pharos-mo-stage:focus-visible){box-shadow:inset 0 0 0 2px var(--mo-accent)}
:where(.pharos-mo-scene){display:none;flex-direction:column;gap:14px;width:100%}
:where(.pharos-mo-scene[data-mo-active="1"]){display:flex;animation:pharosMoIn .36s cubic-bezier(.22,1,.36,1) both}
@keyframes pharosMoIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
:where(.pharos-mo-scene-top){display:flex;align-items:center;justify-content:space-between;gap:12px}
:where(.pharos-mo-kicker){display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--mo-mute);font-variant-numeric:tabular-nums}
:where(.pharos-mo-bar){display:inline-block;width:18px;height:2px;background:var(--mo-ink)}
:where(.pharos-mo-scene[data-mo-tone="accent"] .pharos-mo-bar){background:var(--mo-accent)}
:where(.pharos-mo-scene[data-mo-tone="warn"] .pharos-mo-bar){background:var(--mo-warn)}
:where(.pharos-mo-scene[data-mo-tone="danger"] .pharos-mo-bar){background:var(--mo-danger)}
:where(.pharos-mo-scene[data-mo-tone="ok"] .pharos-mo-bar){background:var(--mo-ok)}
:where(.pharos-mo-headline){margin:0;font-size:clamp(20px,2.8vw,28px);font-weight:700;line-height:1.18;letter-spacing:-.02em;color:var(--mo-ink);max-width:34ch}
:where(.pharos-mo-scene[data-mo-kind="quote"] .pharos-mo-headline){font-size:clamp(19px,2.5vw,25px);padding-left:16px;border-left:2px solid var(--mo-accent)}
:where(.pharos-mo-body){margin:0;font-size:14.5px;line-height:1.55;color:var(--mo-mute);max-width:60ch}
:where(.pharos-mo-metrics){display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:0;margin-top:4px;border-top:1px solid var(--mo-ink);border-bottom:1px solid var(--mo-rule)}
:where(.pharos-mo-metric){padding:12px 14px 12px;border-left:1px solid var(--mo-rule);min-width:0}
:where(.pharos-mo-metric:first-child){padding-left:0;border-left:0}
:where(.pharos-mo-metric-val){font-size:clamp(20px,2.6vw,26px);font-weight:700;line-height:1.15;letter-spacing:-.01em;font-variant-numeric:tabular-nums;color:var(--mo-ink)}
:where(.pharos-mo-metric[data-mo-tone="accent"] .pharos-mo-metric-val){color:var(--mo-accent)}
:where(.pharos-mo-metric[data-mo-tone="warn"] .pharos-mo-metric-val){color:var(--mo-warn)}
:where(.pharos-mo-metric[data-mo-tone="danger"] .pharos-mo-metric-val){color:var(--mo-danger)}
:where(.pharos-mo-metric-lab){margin-top:4px;font-size:12.5px;line-height:1.35;color:var(--mo-mute)}
:where(.pharos-mo-metric-delta){margin-top:2px;font-size:11.5px;color:var(--mo-faint);font-variant-numeric:tabular-nums}
:where(.pharos-mo-steps){list-style:none;margin:2px 0 0;padding:0;border-top:1px solid var(--mo-rule)}
:where(.pharos-mo-step){display:grid;grid-template-columns:28px minmax(0,1fr);gap:10px;padding:8px 0;border-bottom:1px solid var(--mo-rule);align-items:baseline}
:where(.pharos-mo-step-idx){font-size:12px;font-weight:600;color:var(--mo-faint);font-variant-numeric:tabular-nums}
:where(.pharos-mo-step[data-mo-state="active"] .pharos-mo-step-idx){color:var(--mo-accent)}
:where(.pharos-mo-step[data-mo-state="warn"] .pharos-mo-step-idx){color:var(--mo-warn)}
:where(.pharos-mo-step-main){min-width:0}
:where(.pharos-mo-step-lab){font-size:13.5px;font-weight:600;color:var(--mo-ink)}
:where(.pharos-mo-step-det){font-size:12.5px;color:var(--mo-mute);margin-left:8px}
:where(.pharos-mo-compare){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;border-top:1px solid var(--mo-ink);border-bottom:1px solid var(--mo-rule);margin-top:4px}
:where(.pharos-mo-col){padding:12px 16px;border-left:1px solid var(--mo-rule);min-width:0}
:where(.pharos-mo-col:first-child){padding-left:0;border-left:0}
:where(.pharos-mo-col-title){font-size:12.5px;font-weight:700;color:var(--mo-ink);margin:0 0 8px}
:where(.pharos-mo-col:last-child .pharos-mo-col-title){color:var(--mo-accent)}
:where(.pharos-mo-col ul){margin:0;padding-left:16px;font-size:13px;line-height:1.5;color:var(--mo-mute)}
:where(.pharos-mo-col li){margin:0 0 4px}
:where(.pharos-mo-img-wrap){margin-top:4px;border:1px solid var(--mo-rule);background:var(--mo-surface);max-height:220px;overflow:hidden}
:where(.pharos-mo-img-wrap img){display:block;width:100%;max-height:220px;object-fit:contain}
:where(.pharos-mo-caption){margin-top:auto;padding-top:10px;border-top:1px solid var(--mo-rule);font-size:12.5px;line-height:1.45;color:var(--mo-mute);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
:where(.pharos-mo-progress){height:2px;width:100%;background:var(--mo-rule);position:relative;overflow:hidden}
:where(.pharos-mo-progress-fill){height:100%;width:0;background:var(--mo-accent);transition:width .12s linear}
:where(.pharos-mo-ctrl){display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:8px 14px;border-top:1px solid var(--mo-rule);background:var(--mo-surface)}
:where(.pharos-mo-btn){appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;padding:0 10px;font-family:var(--mo-sans);font-size:12px;font-weight:400;color:var(--mo-mute);background:transparent;border:1px solid transparent;border-radius:2px;cursor:pointer;transition:color .12s ease,border-color .12s ease,background-color .12s ease}
:where(.pharos-mo-btn:hover){color:var(--mo-ink);border-color:var(--mo-border);background:var(--mo-bg)}
:where(.pharos-mo-btn:focus-visible){outline:2px solid var(--mo-accent);outline-offset:1px}
:where(.pharos-mo-btn[data-mo-toggle="1"]){min-width:64px;margin-right:4px;font-weight:600;color:var(--mo-bg);background:var(--mo-ink);border-color:var(--mo-ink)}
:where(.pharos-mo-btn[data-mo-toggle="1"]:hover){opacity:.88;color:var(--mo-bg);background:var(--mo-ink);border-color:var(--mo-ink)}
:where(.pharos-mo-btn[data-mo-toggle="1"][data-mo-playing="1"]){color:var(--mo-ink);background:var(--mo-bg);border-color:var(--mo-ink)}
:where(.pharos-mo-time){font-size:12px;color:var(--mo-faint);font-variant-numeric:tabular-nums;margin-left:auto}
:where(.pharos-mo-chapters){display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:0;border-top:1px solid var(--mo-rule);background:var(--mo-bg)}
:where(.pharos-mo-chapters[data-mo-cols="2"]){grid-template-columns:repeat(2,minmax(0,1fr))}
:where(.pharos-mo-ch){appearance:none;display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:baseline;gap:8px;width:100%;padding:8px 14px;font-family:var(--mo-sans);font-size:13px;font-weight:400;line-height:1.4;text-align:left;color:var(--mo-mute);background:transparent;border:0;border-bottom:1px solid var(--mo-rule);border-radius:0;cursor:pointer;transition:background-color .12s ease,color .12s ease,box-shadow .12s ease}
:where(.pharos-mo-chapters:not([data-mo-cols="2"]) .pharos-mo-ch:last-child){border-bottom:0}
:where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:nth-child(even)){border-left:1px solid var(--mo-rule)}
:where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:last-child),:where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:nth-child(odd):nth-last-child(2)){border-bottom:0}
:where(.pharos-mo-ch:hover){color:var(--mo-ink);background:var(--mo-surface)}
:where(.pharos-mo-ch:focus-visible){outline:2px solid var(--mo-accent);outline-offset:-2px}
:where(.pharos-mo-ch[aria-current="step"]){color:var(--mo-ink);font-weight:600;background:var(--mo-subtle);box-shadow:inset 2px 0 0 var(--mo-accent)}
:where(.pharos-mo-ch-idx){font-size:11.5px;font-weight:600;color:var(--mo-faint);font-variant-numeric:tabular-nums}
:where(.pharos-mo-ch[aria-current="step"] .pharos-mo-ch-idx){color:var(--mo-accent)}
:where(.pharos-mo-ch-lab){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
:where(.pharos-mo-ch-t){font-size:12px;font-weight:400;color:var(--mo-faint);font-variant-numeric:tabular-nums;white-space:nowrap}
:where(.pharos-mo-audio){display:none}
@container (max-width:560px){
  :where(.pharos-mo-chapters[data-mo-cols="2"]){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:nth-child(even)){border-left:0}
  :where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:nth-child(odd):nth-last-child(2)){border-bottom:1px solid var(--mo-rule)}
}
@media (max-width:640px){
  :where(.pharos-mo-stage){padding:18px 16px;aspect-ratio:auto!important;min-height:240px}
  :where(.pharos-mo-compare){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-mo-col){padding:10px 0;border-left:0;border-top:1px solid var(--mo-rule)}
  :where(.pharos-mo-col:first-child){border-top:0}
  :where(.pharos-mo-chapters[data-mo-cols="2"]){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:nth-child(even)){border-left:0}
  :where(.pharos-mo-chapters[data-mo-cols="2"] .pharos-mo-ch:nth-child(odd):nth-last-child(2)){border-bottom:1px solid var(--mo-rule)}
}
@media (prefers-reduced-motion:reduce){
  :where(.pharos-mo-scene[data-mo-active="1"]){animation:none}
  :where(.pharos-mo-progress-fill){transition:none}
}
</style>`;

function formatClock(sec: number): string {
  const whole = Math.max(0, Math.round(sec));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function resolveSceneKind(scene: MotionScene, motionType: MotionType): MotionSceneKind {
  if (scene.kind) return scene.kind;
  if (scene.compare) return 'compare';
  if (scene.metrics && scene.metrics.length > 0) return 'metrics';
  if (scene.steps && scene.steps.length > 0) return 'steps';
  if (motionType === 'walkthrough') return 'statement';
  return 'statement';
}

function renderSceneVisual(scene: MotionScene, kind: MotionSceneKind): string {
  const parts: string[] = [];

  if (scene.metrics && scene.metrics.length > 0) {
    const tiles = scene.metrics
      .map((m) => {
        const toneAttr = m.tone && m.tone !== 'neutral' ? ` data-mo-tone="${escapeXml(m.tone)}"` : '';
        return `<div class="pharos-mo-metric"${toneAttr}><div class="pharos-mo-metric-val">${escapeXml(m.value)}</div><div class="pharos-mo-metric-lab">${escapeXml(m.label)}</div>${m.delta ? `<div class="pharos-mo-metric-delta">${escapeXml(m.delta)}</div>` : ''}</div>`;
      })
      .join('');
    parts.push(`<div class="pharos-mo-metrics">${tiles}</div>`);
  }

  if (scene.steps && scene.steps.length > 0) {
    const rows = scene.steps
      .map((st, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        const stateAttr = st.state ? ` data-mo-state="${escapeXml(st.state)}"` : '';
        return `<li class="pharos-mo-step"${stateAttr}><span class="pharos-mo-step-idx">${num}</span><div class="pharos-mo-step-main"><span class="pharos-mo-step-lab">${escapeXml(st.label)}</span>${st.detail ? `<span class="pharos-mo-step-det">${escapeXml(st.detail)}</span>` : ''}</div></li>`;
      })
      .join('');
    parts.push(`<ol class="pharos-mo-steps">${rows}</ol>`);
  }

  if (scene.compare) {
    const leftLis = scene.compare.leftItems.map((it) => `<li>${escapeXml(it)}</li>`).join('');
    const rightLis = scene.compare.rightItems.map((it) => `<li>${escapeXml(it)}</li>`).join('');
    parts.push(
      `<div class="pharos-mo-compare"><div class="pharos-mo-col"><div class="pharos-mo-col-title">${escapeXml(scene.compare.leftTitle)}</div><ul>${leftLis}</ul></div><div class="pharos-mo-col"><div class="pharos-mo-col-title">${escapeXml(scene.compare.rightTitle)}</div><ul>${rightLis}</ul></div></div>`,
    );
  }

  if (scene.imageFileId) {
    const src = `/api/files/${encodeURIComponent(scene.imageFileId)}/content`;
    const alt = escapeXml(scene.imageAlt ?? scene.headline);
    parts.push(
      `<div class="pharos-mo-img-wrap"><img src="${escapeXml(src)}" alt="${alt}" loading="lazy" /></div>`,
    );
  }

  // Keep kind referenced so quote/statement layouts never lose semantic hook
  void kind;
  return parts.join('\n');
}

export interface RenderMotionOptions {
  ariaLabel?: string;
}

/**
 * Deterministically compiles a validated declarative Motion Brief spec into a
 * self-contained, zero-script-dependency-on-initial-frame Swiss kinetic stage.
 * Interactive playback/scrubber/audio-sync is driven automatically by `PHAROS_BRIDGE_SCRIPT`.
 */
export function renderMotionBrief(typed: TypedMotionSpec, opts?: RenderMotionOptions): string {
  const { type, spec } = typed;
  const aspect: MotionAspect = spec.aspect ?? '16:9';
  const loop = spec.loop === true;
  const autoplay = spec.autoplay === true;
  const label = escapeXml(spec.title ?? opts?.ariaLabel ?? `Motion ${type}`);

  const timings: Array<{ start: number; duration: number }> = [];
  let totalSec = 0;
  for (const sc of spec.scenes) {
    const dur = sc.durationSec ?? 5;
    timings.push({ start: totalSec, duration: dur });
    totalSec += dur;
  }

  const totalCount = spec.scenes.length;
  const initialPct = totalSec > 0 ? Math.min(100, Math.round(((timings[0]?.duration ?? 0) / totalSec) * 100)) : 0;

  const sceneHtml = spec.scenes
    .map((sc, idx) => {
      const t = timings[idx]!;
      const kind = resolveSceneKind(sc, type);
      const tone: MotionTone = sc.tone ?? (idx === 0 ? 'accent' : 'neutral');
      const num = String(idx + 1).padStart(2, '0');
      const activeAttr = idx === 0 ? ' data-mo-active="1"' : '';
      const visualHtml = renderSceneVisual(sc, kind);
      const fileBtn = sc.fileId
        ? `<button type="button" data-file-id="${escapeXml(sc.fileId)}">${escapeXml(sc.fileLabel ?? 'Open source')}</button>`
        : '';
      const hasFooter = Boolean(sc.caption || fileBtn);
      const footerHtml = hasFooter
        ? `<div class="pharos-mo-caption"><span>${sc.caption ? escapeXml(sc.caption) : ''}</span>${fileBtn}</div>`
        : '';
      return [
        `<div class="pharos-mo-scene" data-mo-scene="${idx}" data-mo-kind="${escapeXml(kind)}" data-mo-tone="${escapeXml(tone)}" data-mo-start="${t.start}" data-mo-duration="${t.duration}"${activeAttr}>`,
        `<div class="pharos-mo-scene-top"><span class="pharos-mo-kicker"><span class="pharos-mo-bar" aria-hidden="true"></span><span>${num} · ${escapeXml(sc.label)}</span></span></div>`,
        `<div class="pharos-mo-headline">${escapeXml(sc.headline)}</div>`,
        sc.body ? `<p class="pharos-mo-body">${escapeXml(sc.body)}</p>` : '',
        visualHtml,
        footerHtml,
        `</div>`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

  const chaptersHtml = spec.scenes
    .map((sc, idx) => {
      const t = timings[idx]!;
      const num = String(idx + 1).padStart(2, '0');
      const currentAttr = idx === 0 ? ' aria-current="step"' : '';
      return `<button type="button" class="pharos-mo-ch" data-mo-jump="${idx}"${currentAttr} title="${escapeXml(sc.label)}"><span class="pharos-mo-ch-idx">${num}</span><span class="pharos-mo-ch-lab">${escapeXml(sc.label)}</span><span class="pharos-mo-ch-t">${formatClock(t.start)}</span></button>`;
    })
    .join('');
  const colsAttr = totalCount >= 6 ? ' data-mo-cols="2"' : '';

  const posterAttr = spec.posterFileId
    ? ` data-mo-poster="${escapeXml(`/api/files/${encodeURIComponent(spec.posterFileId)}/content`)}"`
    : '';
  const audioHtml = spec.audioFileId
    ? `<audio class="pharos-mo-audio" preload="metadata" src="${escapeXml(`/api/files/${encodeURIComponent(spec.audioFileId)}/content`)}" data-mo-audio="1"></audio>`
    : '';

  const headTitle = spec.title ? `<span class="pharos-mo-title">${escapeXml(spec.title)}</span>` : `<span class="pharos-mo-title">Motion brief</span>`;
  const headSub = spec.subtitle ? `<span class="pharos-mo-sub">${escapeXml(spec.subtitle)}</span>` : '';

  return [
    `<div class="pharos-mo-shell" data-pharos-mo="1" data-mo-type="${escapeXml(type)}" data-mo-total="${totalSec}" data-mo-loop="${loop ? '1' : '0'}" data-mo-autoplay="${autoplay ? '1' : '0'}"${posterAttr} role="region" aria-label="${label}">`,
    `<div class="pharos-mo-head"><div>${headTitle}${headSub}</div><span class="pharos-mo-counter" data-mo-counter="1">01 / ${String(totalCount).padStart(2, '0')}</span></div>`,
    `<div class="pharos-mo-stage" data-mo-stage="1" data-mo-aspect="${escapeXml(aspect)}" tabindex="0">`,
    sceneHtml,
    `</div>`,
    `<div class="pharos-mo-progress" aria-hidden="true"><div class="pharos-mo-progress-fill" data-mo-progress="1" style="width:${initialPct}%"></div></div>`,
    `<div class="pharos-mo-ctrl">`,
    `<button type="button" class="pharos-mo-btn" data-mo-toggle="1" data-mo-playing="0" aria-label="Play motion brief">Play</button>`,
    `<button type="button" class="pharos-mo-btn" data-mo-prev="1" aria-label="Previous scene">Prev</button>`,
    `<button type="button" class="pharos-mo-btn" data-mo-next="1" aria-label="Next scene">Next</button>`,
    `<button type="button" class="pharos-mo-btn" data-mo-restart="1" aria-label="Restart motion brief">Restart</button>`,
    `<span class="pharos-mo-time" data-mo-time="1">0:00 / ${formatClock(totalSec)}</span>`,
    `</div>`,
    `<div class="pharos-mo-chapters"${colsAttr} role="group" aria-label="Motion scenes">${chaptersHtml}</div>`,
    audioHtml,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n');
}
