// Measures the one top bar on the five main pages and checks they line up.
//
// Usage (against your own copy of the data, never the live server):
//   node apps/web/scripts/measure-top-bar.mjs http://localhost:52xx [screenshot-folder] [projectId] [reportId]
//
// Optional environment settings:
//   PLAYWRIGHT_CORE  path to a playwright-core module (index.mjs or its folder)
//   BROWSER_PATH     path to a Chrome or Chromium program
//   WINDOW_WIDTH     window width in pixels (default 1440); 1920 checks a wide screen
//
// For each page it reads, in a WINDOW_WIDTH x 900 window: the bar's height, the breadcrumb's left x and
// the right action area's right x. All three must be equal on every page; the script exits 1
// if they are not. With a screenshot folder it also saves the project page and the report page
// in light and dark at the same crop.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  (process.argv[5] && ws.documents.find((d) => d.id === process.argv[5])) ??
  ws.documents.find((d) => d.html);
const projectId = process.argv[4] ?? reportDoc?.projectId ?? ws.projects[0]?.id;
const pages = [
  { name: 'Project page', file: 'project', path: `/projects/${projectId}` },
  {
    name: 'Report page',
    file: 'report',
    path: `/projects/${reportDoc?.projectId}/docs/${reportDoc?.id}`,
  },
  { name: 'Library', file: 'library', path: `/projects/${projectId}/docs` },
  { name: 'Inbox', file: 'inbox', path: '/inbox' },
  { name: 'Portfolio', file: 'portfolio', path: '/' },
];

const browser = await chromium.launch({
  executablePath: findBrowser(),
  args: ['--use-mock-keychain', '--password-store=basic'],
});

async function openPage(theme) {
  const ctx = await browser.newContext({
    viewport: { width: Number(process.env.WINDOW_WIDTH ?? 1440), height: 900 },
    colorScheme: theme,
  });
  const page = await ctx.newPage();
  await page.goto(`${base}/`);
  await page.evaluate((t) => {
    localStorage.setItem('pharos-v2-m1-theme', t);
    localStorage.setItem('pharos-v2-hide-samples', '0');
  }, theme);
  return { ctx, page };
}

async function settle(page, path) {
  await page.goto(`${base}${path}`);
  await page.waitForSelector('main', { timeout: 15000 });
  await page.waitForTimeout(1500);
}

if (shotDir) mkdirSync(shotDir, { recursive: true });

const rows = [];
{
  const { ctx, page } = await openPage('light');
  for (const p of pages) {
    await settle(page, p.path);
    if (shotDir) await page.screenshot({ path: join(shotDir, `${p.file}-light.png`) });
    const m = await page.evaluate(() => {
      const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
      const bar = box('[data-top-bar-row]');
      const crumbs = box('[data-top-bar-crumbs]');
      const actions = box('[data-top-bar-actions]');
      const round = (n) => (n === undefined ? 'none' : Math.round(n * 10) / 10);
      return {
        height: round(bar?.height),
        crumbsLeft: round(crumbs?.left),
        actionsRight: round(actions?.right),
      };
    });
    rows.push({ ...p, ...m });
  }
  await ctx.close();
}
if (shotDir) {
  const { ctx, page } = await openPage('dark');
  for (const p of pages.slice(0, 2)) {
    await settle(page, p.path);
    await page.screenshot({ path: join(shotDir, `${p.file}-dark.png`) });
  }
  await ctx.close();
}
await browser.close();

console.log('| Page | Bar height | Breadcrumb left x | Actions right x |');
console.log('|---|---|---|---|');
for (const r of rows) {
  console.log(`| ${r.name} | ${r.height} | ${r.crumbsLeft} | ${r.actionsRight} |`);
}
const same = (key) => rows.every((r) => r[key] !== 'none' && r[key] === rows[0][key]);
const ok = same('height') && same('crumbsLeft') && same('actionsRight');
console.log(ok ? '\nAll five pages line up.' : '\nThe pages do not line up.');
process.exit(ok ? 0 : 1);
