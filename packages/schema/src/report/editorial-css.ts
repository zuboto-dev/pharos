import { compileReportCharts } from '../charts/html.js';
import { compileReportDiagrams } from '../diagrams/html.js';
import { compileReportMotions } from '../motion/html.js';
import { analyzeHtmlDocumentStructure, isCspMetaTag, scanHtmlTags } from './html-scan.js';

const PHAROS_EDITORIAL_BASE_MARKER = 'data-pharos-editorial="1"';
const PHAROS_FRAME_STYLE_MARKER = 'data-pharos-frame="1"';

/**
 * Swiss Base Kit (the class is still `pharos-editorial`), injected BEFORE a report's own styles
 * when shown inside Pharos. It is the base for every new report. All rules are scoped to
 * `.pharos-editorial` and wrapped in zero-specificity `:where(...)`, so reports without the class
 * render unchanged, and a report's own `<style>` can override any rule.
 *
 * The look matches the app (apps/web/src/index.css): one sans face, near-black ink, greys for
 * lines, one blue accent, orange only for what waits on the owner (`--slip` / `--warn`), red only
 * for errors (`--danger`). Hairline rules instead of boxes, 0–2 px corners, weights 400/600/700,
 * tabular numbers, sentence-case headings without letter-spaced capitals, and a calm number strip
 * (`.kpis`: numbers in columns with thin rules between them, no cards). Every older variable name
 * stays defined (`--serif` now points at the sans face) so reports written for the first kit keep
 * working.
 */
export const PHAROS_EDITORIAL_BASE = `<style ${PHAROS_EDITORIAL_BASE_MARKER}>
:where(.pharos-editorial){
  --ink:#111111;
  --mute:#555555;
  --faint:#666666;
  --rule:#e5e5e5;
  --rule-strong:#cccccc;
  --tint:#f2f2f2;
  --accent:#0047ff;
  --accent-soft:#ebebeb;
  --slip:#b54700;
  --slip-soft:#fff1e5;
  --warn:#b54700;
  --warn-soft:#fff1e5;
  --danger:#c4161c;
  --danger-soft:#fdecec;
  --ok:#333333;
  --sans:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;
  --serif:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  color:var(--ink);
  font-family:var(--sans);
  font-size:15px;
  font-weight:400;
  line-height:1.6;
  -webkit-font-smoothing:antialiased;
}
:where(html.dark .pharos-editorial){
  --ink:#ededed;
  --mute:#a3a3a3;
  --faint:#939393;
  --rule:#2a2a2a;
  --rule-strong:#3d3d3d;
  --tint:#1c1c1c;
  --accent:#6b9bff;
  --accent-soft:#262626;
  --slip:#ff9640;
  --slip-soft:#2b1a0c;
  --warn:#ff9640;
  --warn-soft:#2b1a0c;
  --danger:#ff7070;
  --danger-soft:#2e1414;
  --ok:#d4d4d4;
}
:where(.pharos-editorial),:where(.pharos-editorial *){box-sizing:border-box}
:where(.pharos-editorial) *::before,:where(.pharos-editorial) *::after{box-sizing:border-box}
:where(body.pharos-editorial,body:has(.pharos-editorial)){margin:0}
:where(.pharos-editorial.page,.pharos-editorial .page){max-width:960px;margin:0;padding:8px 0 48px}
:where(.pharos-editorial h1){margin:0 0 12px;font-family:var(--sans);font-weight:700;font-size:clamp(26px,3.2vw,32px);line-height:1.15;letter-spacing:-.02em;color:var(--ink)}
:where(.pharos-editorial .lead){margin:0 0 24px;max-width:68ch;font-size:15px;line-height:1.6;color:var(--mute)}
:where(.pharos-editorial h2){margin:0 0 10px;font-family:var(--sans);font-weight:600;font-size:20px;line-height:1.3;letter-spacing:-.01em;color:var(--ink)}
:where(.pharos-editorial h3){margin:18px 0 8px;font-family:var(--sans);font-weight:600;font-size:15px;line-height:1.35;color:var(--ink)}
:where(.pharos-editorial h4){margin:14px 0 6px;font-family:var(--sans);font-weight:600;font-size:13px;line-height:1.4;color:var(--ink)}
:where(.pharos-editorial p){margin:0 0 12px}
:where(.pharos-editorial strong,.pharos-editorial b){font-weight:600}
:where(.pharos-editorial a){color:var(--accent);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px}
:where(.pharos-editorial code,.pharos-editorial kbd,.pharos-editorial samp,.pharos-editorial pre){font-family:var(--mono);font-size:.9em}
:where(.pharos-editorial hr){margin:24px 0;border:0;border-top:1px solid var(--rule)}
:where(.pharos-editorial .kpis){display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0;padding:0;margin:0 0 28px;border-top:1px solid var(--ink);border-bottom:1px solid var(--rule)}
:where(.pharos-editorial .kpi){min-width:0;padding:12px 16px 14px;border-left:1px solid var(--rule)}
:where(.pharos-editorial .kpi:first-child){padding-left:0;border-left:0}
:where(.pharos-editorial .kpi .val){font-family:var(--sans);font-weight:700;font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.01em;color:var(--ink)}
:where(.pharos-editorial .kpi .lab){margin-top:4px;font-size:13px;line-height:1.4;color:var(--mute)}
:where(.pharos-editorial .kpi .delta){margin-top:2px;font-size:12px;line-height:1.4;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial .kpi.accent .val){color:var(--accent)}
:where(.pharos-editorial .kpi.slip .val,.pharos-editorial .kpi.warn .val){color:var(--slip)}
:where(.pharos-editorial .kpi.danger .val){color:var(--danger)}
:where(.pharos-editorial .kpi.ok .val){color:var(--ok)}
:where(.pharos-editorial section.sec){padding-top:24px;margin-top:28px;border-top:1px solid var(--rule)}
:where(.pharos-editorial .sec-num){display:inline-block;margin-right:8px;font-family:var(--sans);font-weight:600;font-size:13px;line-height:1;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial .sec-grid){display:grid;grid-template-columns:minmax(0,1fr) 220px;gap:18px 32px;align-items:start}
:where(.pharos-editorial aside.side){font-size:13px;line-height:1.5;color:var(--mute);padding-left:16px;border-left:1px solid var(--rule)}
:where(.pharos-editorial aside.side strong){color:var(--ink);font-weight:600}
:where(.pharos-editorial table){width:100%;border-collapse:collapse;margin:12px 0;font-size:14px;line-height:1.45}
:where(.pharos-editorial th){text-align:left;font-weight:600;font-size:13px;color:var(--ink);padding:8px 12px 8px 0;border-bottom:1px solid var(--ink)}
:where(.pharos-editorial td){padding:9px 12px 9px 0;border-bottom:1px solid var(--rule);vertical-align:top}
:where(.pharos-editorial td,.pharos-editorial th){font-variant-numeric:tabular-nums}
:where(.pharos-editorial .num){text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
:where(.pharos-editorial figure){margin:16px 0 8px}
:where(.pharos-editorial figcaption,.pharos-editorial .fig){margin-top:8px;font-size:12px;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial svg text){font-family:var(--sans)}
:where(.pharos-editorial .st){display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--ink);white-space:nowrap}
:where(.pharos-editorial .dot){display:inline-block;width:7px;height:7px;border-radius:0;background:var(--faint);flex:0 0 auto}
:where(.pharos-editorial .dot.ok){background:var(--ok)}
:where(.pharos-editorial .dot.slip,.pharos-editorial .dot.warn){background:var(--slip)}
:where(.pharos-editorial .dot.danger){background:var(--danger)}
:where(.pharos-editorial .dot.accent){background:var(--accent)}
:where(.pharos-editorial .compare){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;margin:16px 0;border-top:1px solid var(--ink);border-bottom:1px solid var(--rule)}
:where(.pharos-editorial .compare>*){min-width:0;padding:14px 18px 16px;border-left:1px solid var(--rule)}
:where(.pharos-editorial .compare>*:first-child){padding-left:0;border-left:0}
:where(.pharos-editorial .compare h3,.pharos-editorial .compare h4){margin:0 0 8px}
:where(.pharos-editorial .compare>*>:last-child){margin-bottom:0}
:where(.pharos-editorial .steps){list-style:none;margin:14px 0;padding:0;counter-reset:pharos-step;border-top:1px solid var(--rule)}
:where(.pharos-editorial .steps>li){position:relative;counter-increment:pharos-step;padding:11px 0 11px 36px;border-bottom:1px solid var(--rule)}
:where(.pharos-editorial .steps>li)::before{content:counter(pharos-step,decimal-leading-zero);position:absolute;left:0;top:11px;font-weight:600;font-size:13px;line-height:1.6;color:var(--faint);font-variant-numeric:tabular-nums}
:where(.pharos-editorial .steps>li>:last-child){margin-bottom:0}
:where(.pharos-editorial .callout){margin:16px 0;padding:12px 16px;border:1px solid var(--rule-strong);border-radius:2px;background:var(--tint);font-size:14px;line-height:1.55;color:var(--ink)}
:where(.pharos-editorial .callout.warn,.pharos-editorial .callout.slip){border-color:var(--slip);background:var(--slip-soft)}
:where(.pharos-editorial .callout.danger){border-color:var(--danger);background:var(--danger-soft)}
:where(.pharos-editorial .callout>:last-child){margin-bottom:0}
:where(.pharos-editorial .honesty){margin:20px 0 8px;padding:12px 16px;border-top:1px solid var(--ink);border-right:1px solid var(--rule);border-bottom:1px solid var(--rule);border-left:1px solid var(--rule);border-radius:0;font-size:13px;line-height:1.55;color:var(--mute)}
:where(.pharos-editorial .honesty strong,.pharos-editorial .honesty h3,.pharos-editorial .honesty h4){color:var(--ink)}
:where(.pharos-editorial .honesty>:last-child){margin-bottom:0}
:where(.pharos-editorial details){margin:12px 0;padding:10px 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule)}
:where(.pharos-editorial summary){cursor:pointer;font-weight:600;font-size:13px;color:var(--ink)}
:where(.pharos-editorial button[data-file-id],.pharos-editorial button[data-item-id]){appearance:none;display:inline-flex;align-items:center;gap:5px;padding:2px 8px;margin:1px 4px 1px 0;font-family:var(--sans);font-weight:600;font-size:12px;line-height:1.4;text-align:left;vertical-align:middle;max-width:100%;color:var(--accent);background:var(--tint);border:1px solid var(--rule);border-radius:2px;cursor:pointer;transition:border-color .12s ease,background-color .12s ease}
:where(.pharos-editorial button[data-file-id]:hover,.pharos-editorial button[data-item-id]:hover){border-color:var(--accent);background:var(--accent-soft)}
:where(.pharos-editorial button[data-file-id]:focus-visible,.pharos-editorial button[data-item-id]:focus-visible){outline:2px solid var(--accent);outline-offset:1px}
:where(.pharos-editorial .refs){display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:10px 0 14px;padding-top:8px;border-top:1px solid var(--rule)}
:where(.pharos-editorial ul.refs,.pharos-editorial ol.refs){display:block;padding-left:20px;font-size:13px;line-height:1.55}
:where(.pharos-editorial ul.refs>li,.pharos-editorial ol.refs>li){margin:0 0 4px}
:where(.pharos-editorial .refs-label){font-size:12px;font-weight:600;color:var(--faint);margin-right:2px;white-space:nowrap}
:where(.pharos-editorial .refs>button[data-file-id],.pharos-editorial .refs>button[data-item-id]){display:inline-block;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
:where(.pharos-editorial .video-brief){margin:18px 0 12px;border:1px solid var(--rule-strong);border-radius:2px;background:transparent;overflow:hidden}
:where(.pharos-editorial .video-brief video,.pharos-editorial .video-brief audio){display:block;width:100%;background:#111111}
:where(.pharos-editorial .video-brief video){aspect-ratio:16/9;max-height:540px}
:where(.pharos-editorial .video-brief.ratio-4x3 video){aspect-ratio:4/3}
:where(.pharos-editorial .video-brief.ratio-9x16 video){aspect-ratio:9/16;max-width:360px}
:where(.pharos-editorial .video-brief .video-chapters){display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:0;border-top:1px solid var(--rule);background:transparent}
:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"]){grid-template-columns:repeat(2,minmax(0,1fr))}
:where(.pharos-editorial .video-brief button[data-seek]){appearance:none;display:flex;align-items:baseline;justify-content:space-between;gap:8px;width:100%;padding:8px 14px;font-family:var(--sans);font-size:13px;font-weight:400;line-height:1.4;text-align:left;color:var(--mute);background:transparent;border:0;border-bottom:1px solid var(--rule);border-radius:0;cursor:pointer;font-variant-numeric:tabular-nums;transition:background-color .12s ease,color .12s ease,box-shadow .12s ease}
:where(.pharos-editorial .video-brief .video-chapters:not([data-vb-cols="2"]) button[data-seek]:last-child){border-bottom:0}
:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(even)){border-left:1px solid var(--rule)}
:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:last-child),:where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(odd):nth-last-child(2)){border-bottom:0}
:where(.pharos-editorial .video-brief button[data-seek]:hover){color:var(--ink);background:var(--tint)}
:where(.pharos-editorial .video-brief button[data-seek]:focus-visible){outline:2px solid var(--accent);outline-offset:-2px}
:where(.pharos-editorial .video-brief button[data-seek][aria-pressed="true"]){color:var(--ink);font-weight:600;background:var(--tint);box-shadow:inset 2px 0 0 var(--accent)}
:where(.pharos-editorial .video-brief figcaption){margin:0;padding:8px 14px;border-top:1px solid var(--rule);font-size:12px;color:var(--mute)}
@media (max-width:760px){
  :where(.pharos-editorial .sec-grid){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-editorial aside.side){padding-left:0;padding-top:10px;border-left:0;border-top:1px solid var(--rule)}
  :where(.pharos-editorial .kpi){padding-left:0;border-left:0}
  :where(.pharos-editorial .compare){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-editorial .compare>*){padding:12px 0;border-left:0;border-top:1px solid var(--rule)}
  :where(.pharos-editorial .compare>*:first-child){border-top:0}
}
@media (max-width:640px){
  :where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"]){grid-template-columns:minmax(0,1fr)}
  :where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(even)){border-left:0}
  :where(.pharos-editorial .video-brief .video-chapters[data-vb-cols="2"] button[data-seek]:nth-child(odd):nth-last-child(2)){border-bottom:1px solid var(--rule)}
}
</style>`;

/**
 * Style added when a report is shown inside Pharos: keeps whole words intact with
 * `overflow-wrap:break-word` (so short words and numbers like "06" never split across
 * lines), while wrapping URLs and inline code/IDs inside table cells with `anywhere` so
 * long identifiers never push a table wider than the frame. html and body never become a
 * scroll box (a report's `height:100vh; overflow:auto` would trap the wheel inside the frame):
 * the frame grows to the report's height and the page scrolls. Added last so it wins over
 * report styles.
 */
const FRAME_STYLE_RULES = `html,body{height:auto!important;max-height:none!important;overflow-y:visible!important}
body{overflow-wrap:break-word}
p,li,td,th,dd,dt,h1,h2,h3,h4,figcaption,blockquote{overflow-wrap:break-word}
td :is(a,code,kbd,samp),th :is(a,code,kbd,samp){overflow-wrap:anywhere}
p,li,dd,h1,h2,h3,h4,figcaption,blockquote{white-space:normal!important}
pre,code{white-space:pre-wrap;overflow-wrap:anywhere}
img,svg,video,canvas,table{max-width:100%}
:where(abbr[title]){text-decoration:none}
:root{--ph-chg-rail:#0047ff;--ph-chg-rail-soft:rgba(0,71,255,.28);--ph-chg-added-bg:rgba(0,71,255,.045);--ph-chg-block-bg:rgba(0,71,255,.075);--ph-chg-badge-bg:#0047ff;--ph-chg-badge-fg:#ffffff;--ph-chg-badge-mod-bg:rgba(0,71,255,.08);--ph-chg-badge-mod-fg:#0047ff;--ph-chg-badge-mod-border:rgba(0,71,255,.32);--ph-chg-outline:rgba(0,71,255,.45);--ph-pl-bg:#ffffff;--ph-pl-surface:#fafafa;--ph-pl-subtle:#f2f2f2;--ph-pl-ink:#111111;--ph-pl-mute:#555555;--ph-pl-faint:#666666;--ph-pl-rule:#e5e5e5;--ph-pl-border:#cccccc;--ph-pl-accent:#0047ff;--ph-pl-shadow:0 8px 24px rgba(0,0,0,.14)}
[data-pharos-change-overlay="1"]{position:absolute;top:0;left:0;width:100%;height:0;overflow:visible;pointer-events:none;z-index:20}
[data-pharos-change="added"]{background:var(--ph-chg-added-bg)!important;box-shadow:0 0 0 6px var(--ph-chg-added-bg)!important;outline:1px solid var(--ph-chg-outline)!important;outline-offset:6px!important;border-radius:2px}
[data-pharos-change="modified"]{outline:1px solid var(--ph-chg-rail-soft)!important;outline-offset:6px!important;border-radius:2px}
[data-pharos-change="modified"][data-pharos-change-section-only="1"]{background:var(--ph-chg-added-bg)!important;box-shadow:0 0 0 6px var(--ph-chg-added-bg)!important;outline-color:var(--ph-chg-outline)!important}
[data-pharos-block-change="1"]{background:var(--ph-chg-block-bg)!important;box-shadow:0 0 0 3px var(--ph-chg-block-bg)!important;border-radius:2px}
tr[data-pharos-block-change="1"]{background:var(--ph-chg-block-bg)!important;box-shadow:none!important}
tr[data-pharos-block-change="1"]>td:first-child,tr[data-pharos-block-change="1"]>th:first-child{box-shadow:inset 2px 0 0 var(--ph-chg-rail)}
figure[data-pharos-block-change="1"],svg[data-pharos-block-change="1"],.kpi[data-pharos-block-change="1"]{background:var(--ph-chg-added-bg)!important;outline:1.5px solid var(--ph-chg-outline)!important;outline-offset:3px!important;box-shadow:none!important}
details[data-pharos-change-inside="1"]>summary{background:var(--ph-chg-block-bg)!important;box-shadow:0 0 0 3px var(--ph-chg-block-bg)!important;border-radius:2px}
[data-pharos-change-pulse="1"]{outline:2px solid var(--ph-chg-rail)!important;outline-offset:3px!important;border-radius:2px}
.pharos-change-badge{position:absolute;top:0;right:4px;z-index:20;pointer-events:none;display:inline-flex;align-items:center;padding:1px 6px;font-family:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;font-size:11px;font-weight:600;line-height:1.45;letter-spacing:0;border-radius:2px;white-space:nowrap}
.pharos-change-badge-added{background:var(--ph-chg-badge-bg);color:var(--ph-chg-badge-fg);border:1px solid var(--ph-chg-badge-bg)}
.pharos-change-badge-modified{background:var(--ph-chg-badge-mod-bg);color:var(--ph-chg-badge-mod-fg);border:1px solid var(--ph-chg-badge-mod-border)}
[data-pharos-ref-row="1"]{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 12px}
[data-pharos-ref-row="1"]>[data-pharos-ref-label="1"]{font-size:12px;font-weight:600;color:var(--ph-pl-faint);margin-right:2px;white-space:nowrap}
[data-pharos-ref-row="1"]>button[data-file-id],[data-pharos-ref-row="1"]>button[data-item-id]{display:inline-block;margin:0!important;max-width:100%;white-space:nowrap!important;overflow:hidden;text-overflow:ellipsis;text-align:left;vertical-align:middle}
body [data-pharos-player-skinned="1"]{box-sizing:border-box;position:relative;margin:18px 0 12px;border:1px solid var(--ph-pl-border);border-radius:2px;background:var(--ph-pl-bg);overflow:visible;outline:none;container-type:inline-size;font-family:"Helvetica Neue",Helvetica,Inter,"Segoe UI",Roboto,Arial,system-ui,sans-serif;color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"]:focus-visible{box-shadow:inset 0 0 0 2px var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"]{position:relative;margin:0 auto;border:0;border-radius:2px 2px 0 0;overflow:hidden}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]{box-sizing:border-box;position:absolute;inset:0;z-index:8;appearance:none;display:flex;align-items:center;justify-content:center;width:100%;height:100%;margin:0;padding:0;border:0;border-radius:0;background:#111111;cursor:pointer;overflow:hidden}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"][hidden]{display:none!important}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]::after{content:"";position:absolute;inset:0;z-index:1;background:rgba(17,17,17,.16);transition:background-color .15s ease;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:hover::after,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:focus-visible::after{background:rgba(17,17,17,.26)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] .pharos-pl-cover-img{position:absolute;inset:0;z-index:0;width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] .pharos-pl-cover-play{position:relative;z-index:2;display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:2px;background:rgba(17,17,17,.88);color:#ffffff;border:1px solid rgba(255,255,255,.32);box-shadow:0 6px 20px rgba(0,0,0,.32);transition:background-color .14s ease,border-color .14s ease,transform .14s ease;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] .pharos-pl-cover-play::before{content:"";display:block;width:15px;height:18px;margin-left:3px;background:currentColor;clip-path:polygon(10% 4%,96% 50%,10% 96%)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:hover .pharos-pl-cover-play,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:focus-visible .pharos-pl-cover-play{background:var(--ph-pl-accent);border-color:var(--ph-pl-accent);color:#ffffff;transform:scale(1.04)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="cover"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:-2px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"]:not(.desktop){border-left:1px solid var(--ph-pl-rule);border-right:1px solid var(--ph-pl-rule);border-radius:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="hud"]{display:none}
body [data-pharos-player-skinned="1"][data-pharos-player-xray="1"] [data-pharos-player-slot="stage"] [data-pharos-player-slot="hud"]{display:block}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"]{box-sizing:border-box;position:relative;display:flex;align-items:center;flex-wrap:nowrap;gap:8px;height:42px;margin:0;padding:0 12px;border:0;border-top:1px solid var(--ph-pl-rule);border-radius:0;background:var(--ph-pl-surface)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]{order:1;appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:3px;flex:0 0 32px;width:32px;height:28px;min-width:32px;padding:0;font-size:0;line-height:0;color:var(--ph-pl-bg);background:var(--ph-pl-ink);border:1px solid var(--ph-pl-ink);border-radius:2px;cursor:pointer;transition:opacity .12s ease,background-color .12s ease,color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]::before{content:"";display:block;width:10px;height:12px;background:currentColor;clip-path:polygon(12% 4%,96% 50%,12% 96%)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"][data-pharos-playing="1"]::before,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"][data-pharos-playing="1"]::after{content:"";display:block;width:3px;height:11px;background:currentColor;clip-path:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]:hover{opacity:.88}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"][data-pharos-playing="1"]{color:var(--ph-pl-ink);background:var(--ph-pl-bg);border-color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="play"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:1px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]{order:2;-webkit-appearance:none;appearance:none;flex:1 1 60px;min-width:60px;height:20px;margin:0;background:none;cursor:pointer;accent-color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-webkit-slider-runnable-track{height:2px;background:var(--ph-pl-border);border-radius:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:10px;height:10px;margin-top:-4px;border-radius:1px;border:0;background:var(--ph-pl-ink);transition:background-color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]:hover::-webkit-slider-thumb,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]:focus-visible::-webkit-slider-thumb{background:var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-moz-range-track{height:2px;background:var(--ph-pl-border);border-radius:0;border:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]::-moz-range-thumb{width:10px;height:10px;border-radius:1px;border:0;background:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="time"]{order:3;flex:0 0 auto;min-width:72px;text-align:right;font-family:inherit;font-size:12px;font-weight:400;color:var(--ph-pl-faint);font-variant-numeric:tabular-nums;white-space:nowrap}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"]{order:4;position:relative;appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:0 0 28px;width:28px;height:28px;padding:0;color:var(--ph-pl-mute);background:none;border:1px solid rgba(0,0,0,0);border-radius:2px;cursor:pointer;transition:color .12s ease,border-color .12s ease,background-color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"]:hover,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"][aria-expanded="true"]{color:var(--ph-pl-ink);border-color:var(--ph-pl-border);background:var(--ph-pl-bg)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"][data-pharos-has-custom="1"]::after{content:"";position:absolute;top:4px;right:4px;width:4px;height:4px;border-radius:0;background:var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="options"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:1px}
body [data-pharos-player-skinned="1"] .pharos-pl-ic{display:block;width:14px;height:14px;flex:0 0 auto;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"]{box-sizing:border-box;position:absolute;right:12px;bottom:calc(100% + 6px);z-index:25;width:276px;max-width:calc(100% - 24px);max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;margin:0;padding:10px;border:1px solid var(--ph-pl-border);border-radius:2px;background:var(--ph-pl-bg);box-shadow:var(--ph-pl-shadow)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"][hidden]{display:none!important}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-sec{display:flex;flex-direction:column;gap:5px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-sec-head{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--ph-pl-mute)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-sec-head .pharos-pl-ic{width:13px;height:13px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-rate-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-vp-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-vp-grid [data-pharos-player-btn="1"]{padding:0 4px;gap:3px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] .pharos-pl-tools{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding-top:6px;border-top:1px solid var(--ph-pl-rule)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-slot="toolbar"]{display:flex;flex-direction:column;gap:8px;margin:0;padding:8px 0 0;border:0;border-top:1px solid var(--ph-pl-rule);background:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-slot="toolbar"]:first-child{padding-top:0;border-top:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;padding:0 6px;font-family:inherit;font-size:11.5px;font-weight:400;line-height:1;font-variant-numeric:tabular-nums;color:var(--ph-pl-mute);background:none;border:1px solid var(--ph-pl-rule);border-radius:2px;cursor:pointer;white-space:nowrap;transition:color .12s ease,border-color .12s ease,background-color .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"] .pharos-pl-ic{width:12px;height:12px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]:hover{color:var(--ph-pl-ink);border-color:var(--ph-pl-border);background:var(--ph-pl-surface)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"].active,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"][aria-pressed="true"]{color:var(--ph-pl-ink);font-weight:600;background:var(--ph-pl-subtle);border-color:var(--ph-pl-ink)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:1px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-btn="1"]:disabled{opacity:.38;cursor:not-allowed;pointer-events:none}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-rate-native="1"][hidden]{display:none!important}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-vibe="1"]{margin:0;padding:0;border:0;background:none;font-family:inherit;font-size:11px;font-weight:400;letter-spacing:normal;text-transform:none;color:var(--ph-pl-faint)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="drawer"] [data-pharos-player-slot="meta"]{margin:0;padding:6px 0 0;border:0;border-top:1px solid var(--ph-pl-rule);border-radius:0;background:none;font-family:inherit;font-size:11px;line-height:1.4;color:var(--ph-pl-faint)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"]{display:grid;grid-template-columns:minmax(0,1fr);gap:0;margin:0;padding:0;border:0;border-top:1px solid var(--ph-pl-rule);border-radius:0 0 2px 2px;overflow:hidden;background:var(--ph-pl-bg)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"]{box-sizing:border-box;appearance:none;display:grid;grid-template-columns:24px minmax(0,1fr);align-items:baseline;gap:8px;width:100%;margin:0;padding:8px 14px;font-family:inherit;font-size:13px;font-weight:400;line-height:1.4;text-align:left;color:var(--ph-pl-mute);background:none;border:0;border-bottom:1px solid var(--ph-pl-rule);border-radius:0;cursor:pointer;transition:background-color .12s ease,color .12s ease,box-shadow .12s ease}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"]:not([data-pharos-pl-cols="2"]) [data-pharos-player-slot="chapter"]:last-child{border-bottom:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(even){border-left:1px solid var(--ph-pl-rule)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:last-child,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(odd):nth-last-child(2){border-bottom:0}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"]:hover{color:var(--ph-pl-ink);background:var(--ph-pl-surface)}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"]:focus-visible{outline:2px solid var(--ph-pl-accent);outline-offset:-2px}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"].active,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"] [data-pharos-player-slot="chapter"][aria-current="step"]{color:var(--ph-pl-ink);font-weight:600;background:var(--ph-pl-subtle);box-shadow:inset 2px 0 0 var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] .pharos-pl-ch-idx{font-size:11.5px;font-weight:600;color:var(--ph-pl-faint);font-variant-numeric:tabular-nums}
body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapter"].active .pharos-pl-ch-idx,body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapter"][aria-current="step"] .pharos-pl-ch-idx{color:var(--ph-pl-accent)}
body [data-pharos-player-skinned="1"] .pharos-pl-ch-lab{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@container (max-width:560px){
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"]{grid-template-columns:minmax(0,1fr)}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(even){border-left:0}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(odd):nth-last-child(2){border-bottom:1px solid var(--ph-pl-rule)}
}
@container (max-width:280px){
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"]{gap:4px;padding:0 8px}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="scrub"]{flex:1 1 32px;min-width:32px}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"] [data-pharos-player-slot="time"]{min-width:0;font-size:11px}
}
@media (max-width:640px){
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="controls"]{padding:0 10px}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"]{grid-template-columns:minmax(0,1fr)}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(even){border-left:0}
  body [data-pharos-player-skinned="1"] [data-pharos-player-slot="chapters"][data-pharos-pl-cols="2"] [data-pharos-player-slot="chapter"]:nth-child(odd):nth-last-child(2){border-bottom:1px solid var(--ph-pl-rule)}
}`;

/** A report that styles its own dark mode sits on the Pharos page with no background of its own. */
export const PHAROS_FRAME_STYLE = `<style ${PHAROS_FRAME_STYLE_MARKER}>
html,body{background:transparent!important}
${FRAME_STYLE_RULES}
html.dark{--ph-chg-rail:#6b9bff;--ph-chg-rail-soft:rgba(107,155,255,.35);--ph-chg-added-bg:rgba(107,155,255,.08);--ph-chg-block-bg:rgba(107,155,255,.13);--ph-chg-badge-bg:#6b9bff;--ph-chg-badge-fg:#0b1220;--ph-chg-badge-mod-bg:rgba(107,155,255,.14);--ph-chg-badge-mod-fg:#9ec0ff;--ph-chg-badge-mod-border:rgba(107,155,255,.38);--ph-chg-outline:rgba(107,155,255,.5);--ph-pl-bg:#0d0d0d;--ph-pl-surface:#141414;--ph-pl-subtle:#1c1c1c;--ph-pl-ink:#ededed;--ph-pl-mute:#a3a3a3;--ph-pl-faint:#939393;--ph-pl-rule:#2a2a2a;--ph-pl-border:#3d3d3d;--ph-pl-accent:#6b9bff;--ph-pl-shadow:0 10px 28px rgba(0,0,0,.55)}
</style>`;

/**
 * A report written for light only keeps a light page in dark mode, so its dark text stays readable.
 * (Its own background stays in light mode too.) The `data-pharos-light-only` mark tells the bridge
 * never to switch the page to dark, so nothing inside it (pop-up notes included) turns dark.
 */
export const PHAROS_FRAME_STYLE_LIGHT_ONLY = `<style ${PHAROS_FRAME_STYLE_MARKER} data-pharos-light-only="1">
html{color-scheme:light}
html.dark,html.dark body{background-color:#ffffff}
html.dark .pharos-dg{--dg-bg:#ffffff;--dg-surface:#ffffff;--dg-subtle:#f2f2f2;--dg-ink:#111111;--dg-mute:#555555;--dg-faint:#666666;--dg-rule:#e5e5e5;--dg-border:#cccccc;--dg-line:#555555;--dg-accent:#0047ff;--dg-warn:#b54700;--dg-danger:#c4161c;--dg-ok:#333333}
html.dark .pharos-ch{--ch-bg:#ffffff;--ch-surface:#ffffff;--ch-subtle:#f2f2f2;--ch-ink:#111111;--ch-mute:#555555;--ch-faint:#666666;--ch-rule:#e5e5e5;--ch-border:#cccccc;--ch-total:#262626;--ch-accent:#0047ff;--ch-warn:#b54700;--ch-danger:#c4161c;--ch-ok:#333333}
html.dark .pharos-mo{--mo-bg:#ffffff;--mo-surface:#fafafa;--mo-subtle:#f2f2f2;--mo-ink:#111111;--mo-mute:#555555;--mo-faint:#666666;--mo-rule:#e5e5e5;--mo-border:#cccccc;--mo-accent:#0047ff;--mo-accent-soft:#ebebeb;--mo-warn:#b54700;--mo-danger:#c4161c;--mo-ok:#333333}
${FRAME_STYLE_RULES}
</style>`;

/** True when the report styles its own dark mode or opts into the dark-aware `.pharos-editorial` kit. */
export function reportStylesDarkMode(html: string): boolean {
  // Scripts and Pharos-injected styles are left out so injected dark rules never mask light-only reports.
  const withoutInjected = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(
      /<style\b[^>]*data-pharos-(?:editorial|frame|diagram-style|chart-style|motion-style)="1"[^>]*>[\s\S]*?<\/style>/gi,
      '',
    );
  if (
    /\bclass\s*=\s*(?:"[^"]*\bpharos-editorial\b[^"]*"|'[^']*\bpharos-editorial\b[^']*')/i.test(
      withoutInjected,
    )
  ) {
    return true;
  }
  return /html\.dark\b|\.dark\s+[a-z.#*[:]|prefers-color-scheme\s*:\s*dark|\[data-theme=["']?dark/i.test(
    withoutInjected,
  );
}

export function withPharosFrameStyle(html: string): string {
  const darkAware = reportStylesDarkMode(html);
  let out = html;

  if (!out.includes(PHAROS_EDITORIAL_BASE_MARKER)) {
    const { headOpen, firstHtml } = analyzeHtmlDocumentStructure(out);
    if (headOpen) {
      // Keep any leading Pharos CSP <meta> as the very first element inside <head>
      const headTags = scanHtmlTags(out);
      let insertAt = headOpen.end;
      for (const tag of headTags) {
        if (tag.start < headOpen.end) continue;
        if (!tag.isClosing && tag.name === 'meta' && isCspMetaTag(tag.raw)) {
          insertAt = tag.end;
        }
        break;
      }
      out = `${out.slice(0, insertAt)}\n${PHAROS_EDITORIAL_BASE}${out.slice(insertAt)}`;
    } else if (firstHtml) {
      const insertAt = firstHtml.end;
      out = `${out.slice(0, insertAt)}\n${PHAROS_EDITORIAL_BASE}${out.slice(insertAt)}`;
    } else {
      const doctypeMatch = /^\s*<!doctype\b[^>]*>/i.exec(out);
      if (doctypeMatch) {
        const insertAt = doctypeMatch.index + doctypeMatch[0].length;
        out = `${out.slice(0, insertAt)}\n${PHAROS_EDITORIAL_BASE}${out.slice(insertAt)}`;
      } else {
        out = `${PHAROS_EDITORIAL_BASE}\n${out}`;
      }
    }
  }

  out = compileReportDiagrams(out);
  out = compileReportCharts(out);
  out = compileReportMotions(out);

  const style = darkAware ? PHAROS_FRAME_STYLE : PHAROS_FRAME_STYLE_LIGHT_ONLY;
  const existingFrameTag = scanHtmlTags(out).find(
    (t) =>
      !t.isClosing &&
      t.name === 'style' &&
      /\bdata-pharos-frame\s*=\s*["']?1["']?/i.test(t.raw),
  );
  if (existingFrameTag) {
    out = `${out.slice(0, existingFrameTag.start)}${style}${out.slice(existingFrameTag.bodyEnd)}`;
  } else {
    const { headClose, lastStyleEnd } = analyzeHtmlDocumentStructure(out);
    if (headClose) {
      out = `${out.slice(0, headClose.start)}${style}\n${out.slice(headClose.start)}`;
    } else if (lastStyleEnd !== -1) {
      out = `${out.slice(0, lastStyleEnd)}\n${style}${out.slice(lastStyleEnd)}`;
    } else {
      out = `${style}\n${out}`;
    }
  }

  return out;
}
