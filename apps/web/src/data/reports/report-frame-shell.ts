/**
 * Executive, precision HTML/CSS/SVG report frame shell.
 * - Disciplined neutral surface palette, zero emojis, hairline borders, tabular numerals
 * - Syncs light/dark theme live from the parent frame via postMessage
 * - Auto-reports height via ResizeObserver so reports never show nested scrollbars
 * - Exposes window.pharos.openFile(fileId) to open attached source files in Pharos
 */
export const FILE_ICON_SVG =
  '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

export const INFO_ICON_SVG =
  '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>';

export function wrapVisualReport(params: {
  title: string;
  body: string;
  script?: string;
  extraStyles?: string;
}): string {
  const { title, body, script = '', extraStyles = '' } = params;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;">
<title>${escapeHtml(title)}</title>
<style>
:root{
  --bg:#f6f6f4; --card:#ffffff; --s2:#f0f0ec; --ink:#111315; --mute:#555b66; --faint:#8a909b; --line:#e2e2dc; --line2:#ebebea;
  --accent:#1f4e9e; --accent-soft:#edf2fb;
  --ok:#166f4b; --ok-soft:#eaf5ef;
  --warn:#9a5b13; --warn-soft:#faf2e6;
  --no:#a62b2b; --no-soft:#faecec;
  --shadow:0 1px 2px rgba(17,19,21,.04);
}
html.dark{
  --bg:#0b0d11; --card:#12151b; --s2:#181c24; --ink:#eceef2; --mute:#8f97a6; --faint:#5f6775; --line:#232833; --line2:#1a1f29;
  --accent:#6d98f0; --accent-soft:#162136;
  --ok:#47b887; --ok-soft:#122920;
  --warn:#e29e4f; --warn-soft:#2b2013;
  --no:#e56b6b; --no-soft:#2e1717;
  --shadow:none;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;color:var(--ink);font:13.5px/1.5 -apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
.report{padding:2px 0 24px}
h1{font-size:22px;line-height:1.25;letter-spacing:-.02em;margin:0;font-weight:700}
h2{font-size:15.5px;letter-spacing:-.01em;margin:0;font-weight:650}
h3{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--mute);margin:0 0 12px;font-weight:650}
.sub{color:var(--mute);margin:0}
.small{font-size:12px}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
.ic{width:13px;height:13px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:none}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;box-shadow:var(--shadow)}
.grid{display:grid;gap:14px}
.g2{grid-template-columns:1fr 1fr}.g3{grid-template-columns:repeat(3,1fr)}.g4{grid-template-columns:repeat(4,1fr)}
.sec{margin-top:16px}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tag{display:inline-flex;align-items:center;gap:5px;font-size:11px;padding:2px 8px;border-radius:4px;font-weight:600;border:1px solid var(--line);background:var(--s2);color:var(--mute);white-space:nowrap}
.tag.accent{border-color:transparent;background:var(--accent-soft);color:var(--accent)}
.tag.ok{border-color:transparent;background:var(--ok-soft);color:var(--ok)}
.tag.warn{border-color:transparent;background:var(--warn-soft);color:var(--warn)}
.tag.no{border-color:transparent;background:var(--no-soft);color:var(--no)}
.kpi{padding:15px 17px;border-radius:10px;background:var(--card);border:1px solid var(--line)}
.kpi .val{font-size:24px;font-weight:700;letter-spacing:-.025em;line-height:1.15}
.kpi .lab{font-size:11.5px;color:var(--mute);margin-top:4px;font-weight:500}
.kpi .delta{font-size:11px;font-weight:600;margin-top:5px}
.meter{height:6px;border-radius:3px;background:var(--s2);overflow:hidden}
.meter > i{display:block;height:100%;border-radius:3px}
.btn-filter{border:1px solid var(--line);background:var(--card);color:var(--mute);font:inherit;font-size:11.5px;font-weight:600;padding:4px 10px;border-radius:6px;cursor:pointer;transition:all .12s}
.btn-filter:hover{border-color:var(--faint);color:var(--ink)}
.btn-filter.active{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.src-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:var(--s2);color:var(--ink);font:inherit;font-size:11.5px;font-weight:550;padding:4px 9px;border-radius:6px;cursor:pointer;transition:border-color .12s,color .12s}
.src-btn:hover{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
.table{width:100%;border-collapse:collapse;font-size:12.5px}
.table th{text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--mute);padding:8px 10px;border-bottom:1px solid var(--line);font-weight:650}
.table td{padding:9px 10px;border-bottom:1px solid var(--line2);vertical-align:middle}
.table tr:last-child td{border-bottom:0}
.note{margin-top:16px;padding:11px 14px;border-radius:8px;border:1px solid var(--line);background:var(--s2);font-size:12px;color:var(--mute);display:flex;gap:9px;align-items:flex-start}
svg text{font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif}
${extraStyles}
</style>
</head>
<body>
<div class="report" id="report-root">
${body}
</div>
<script>
(function(){
  const notifyHeight = () => {
    const el = document.getElementById('report-root');
    const h = el ? Math.ceil(el.getBoundingClientRect().height) + 12 : document.documentElement.scrollHeight;
    window.parent.postMessage({ type: 'pharos:height', height: Math.max(220, h) }, '*');
  };
  window.pharos = {
    openFile(fileId) {
      window.parent.postMessage({ type: 'pharos:open-file', fileId }, '*');
    },
    notifyHeight,
  };
  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'pharos:theme') {
      document.documentElement.classList.toggle('dark', data.theme === 'dark');
      notifyHeight();
    }
  });
  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-file-id]') : null;
    if (btn) {
      ev.preventDefault();
      window.pharos.openFile(btn.getAttribute('data-file-id'));
    }
  });
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(notifyHeight);
    ro.observe(document.getElementById('report-root'));
  }
  window.addEventListener('load', notifyHeight);
  setTimeout(notifyHeight, 40);
})();
</script>
${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
