// Counts the distinct text sizes and button heights a browser draws on the main screens.
//
// Usage (against your own copy of the data, never the live server):
//   node apps/web/scripts/measure-sizes.mjs http://localhost:52xx [screenshot-folder]
//
// Optional environment settings:
//   PLAYWRIGHT_CORE  path to a playwright-core module (index.mjs or its folder)
//   BROWSER_PATH     path to a Chrome or Chromium program
//
// Only the page itself is measured; a report's own document inside its frame is a separate page
// and is not counted. Text counts only visible elements that hold their own words. Button heights
// are rounded to whole pixels. Goal: at most 5 text sizes and 2 button heights per page.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_TEXT_SIZES = 5;
const MAX_BUTTON_HEIGHTS = 2;

const base = (process.argv[2] ?? '').replace(/\/$/, '');
const shotDir = process.argv[3];
if (!base) {
  console.error('Give the address of your own Pharos copy, e.g. http://localhost:5271');
  process.exit(2);
}
if (/:(4310|5173)\b/.test(base)) {
  console.error('Ports 4310 and 5173 are the live Pharos; measure a copy instead.');
  process.exit(2);
}

function findPlaywright() {
  if (process.env.PLAYWRIGHT_CORE) {
    const p = process.env.PLAYWRIGHT_CORE;
    return p.endsWith('.mjs') ? p : join(p, 'index.mjs');
  }
  const npx = join(homedir(), '.npm', '_npx');
  if (existsSync(npx)) {
    for (const d of readdirSync(npx)) {
      const p = join(npx, d, 'node_modules', 'playwright-core', 'index.mjs');
      if (existsSync(p)) return p;
    }
  }
  throw new Error('playwright-core not found: set PLAYWRIGHT_CORE');
}

function findBrowser() {
  if (process.env.BROWSER_PATH) return process.env.BROWSER_PATH;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (existsSync(cache)) {
    const dirs = readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort()
      .reverse();
    for (const d of dirs) {
      for (const arch of ['chrome-mac-arm64', 'chrome-mac']) {
        const p = join(
          cache,
          d,
          arch,
          'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        );
        if (existsSync(p)) return p;
      }
    }
  }
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(chrome)) return chrome;
  return undefined;
}

const { chromium } = await import(pathToFileURL(findPlaywright()).href);

const ws = await (await fetch(`${base}/api/workspace`)).json();
const reportDoc =
  ws.documents.find((d) => d.kind === 'report' && d.html) ?? ws.documents.find((d) => d.html);
const projectId = reportDoc?.projectId ?? ws.projects[0]?.id;
const pages = [
  { name: 'Portfolio', path: '/' },
  { name: 'Project page', path: `/projects/${projectId}` },
  { name: 'Inbox', path: '/inbox' },
  { name: 'Library', path: `/projects/${projectId}/docs` },
  { name: 'Report page', path: `/projects/${projectId}/docs/${reportDoc?.id}` },
];

const browser = await chromium.launch({
  executablePath: findBrowser(),
  args: ['--use-mock-keychain', '--password-store=basic'],
});
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  colorScheme: 'light',
});
const page = await ctx.newPage();
await page.goto(`${base}/`);
await page.evaluate(() => {
  localStorage.setItem('pharos-v2-m1-theme', 'light');
  localStorage.setItem('pharos-v2-hide-samples', '0');
});
if (shotDir) mkdirSync(shotDir, { recursive: true });

const rows = [];
for (const p of pages) {
  await page.goto(`${base}${p.path}`);
  await page.waitForSelector('main', { timeout: 15000 });
  await page.waitForTimeout(1500);
  if (shotDir) {
    const file = p.name.toLowerCase().replace(/\s+/g, '-');
    await page.screenshot({ path: join(shotDir, `${file}.png`) });
  }
  const m = await page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
    };
    const ownText = (el) =>
      [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '');
    const sizes = new Map();
    for (const el of document.body.querySelectorAll('*')) {
      if (['SCRIPT', 'STYLE', 'IFRAME', 'svg'].includes(el.tagName)) continue;
      if (!ownText(el) || !visible(el)) continue;
      const fs = getComputedStyle(el).fontSize;
      const e = sizes.get(fs) ?? { count: 0, samples: [] };
      e.count += 1;
      if (e.samples.length < 3)
        e.samples.push(
          `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 90)} "${el.textContent.trim().slice(0, 30)}"`,
        );
      sizes.set(fs, e);
    }
    const heights = new Map();
    for (const el of document.body.querySelectorAll('button, [role="button"]')) {
      if (!visible(el)) continue;
      const h = `${Math.round(el.getBoundingClientRect().height)}px`;
      const e = heights.get(h) ?? { count: 0, samples: [] };
      e.count += 1;
      if (e.samples.length < 3)
        e.samples.push(
          `${String(el.className).slice(0, 90)} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`,
        );
      heights.set(h, e);
    }
    return { sizes: [...sizes.entries()], heights: [...heights.entries()] };
  });
  rows.push({ ...p, ...m });
}
await browser.close();

const byPx = (a, b) => parseFloat(a[0]) - parseFloat(b[0]);
console.log('| Page | Text sizes | Button heights | Sizes seen | Heights seen |');
console.log('|---|---|---|---|---|');
let over = 0;
for (const r of rows) {
  const s = r.sizes.sort(byPx);
  const h = r.heights.sort(byPx);
  const bad = s.length > MAX_TEXT_SIZES || h.length > MAX_BUTTON_HEIGHTS;
  if (bad) over += 1;
  console.log(
    `| ${r.name} | ${s.length}${s.length > MAX_TEXT_SIZES ? ' (over)' : ''} | ${h.length}${h.length > MAX_BUTTON_HEIGHTS ? ' (over)' : ''} | ${s.map(([k, v]) => `${k}×${v.count}`).join(' ')} | ${h.map(([k, v]) => `${k}×${v.count}`).join(' ')} |`,
  );
}
if (process.env.SIZE_DETAILS !== '0') {
  for (const r of rows) {
    console.log(`\n## ${r.name} (${r.path})`);
    for (const [k, v] of r.sizes) console.log(`  text ${k} ×${v.count}: ${v.samples.join(' | ')}`);
    for (const [k, v] of r.heights)
      console.log(`  button ${k} ×${v.count}: ${v.samples.join(' | ')}`);
  }
}
console.log(`\n${over} of ${rows.length} pages over the goal (${MAX_TEXT_SIZES} text sizes, ${MAX_BUTTON_HEIGHTS} button heights)`);
