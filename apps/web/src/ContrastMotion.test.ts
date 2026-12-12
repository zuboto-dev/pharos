import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { FillMark } from './components/Marks';

const fsSpecifier = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cssPath = fs.existsSync('src/index.css') ? 'src/index.css' : 'apps/web/src/index.css';
const indexCss = fs.readFileSync(cssPath, 'utf8');

type ThemeName = 'light' | 'dark';
type TokenMap = Record<string, string>;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  if (!match?.[1]) {
    throw new Error(`Could not find CSS block for selector "${selector}"`);
  }
  return match[1];
}

function parseColorTokens(block: string): TokenMap {
  const tokens: TokenMap = {};
  const re = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    tokens[m[1]!] = m[2]!.toLowerCase();
  }
  return tokens;
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid 6-digit hex color: ${hex}`);
  }
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

/** Alpha-composites `fg` at `alpha` (0..1) over opaque `bg` in sRGB. */
function compositeOver(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

interface ContrastPair {
  id: string;
  fg: string;
  bg: string;
  /** Optional foreground opacity composited over `bg` (e.g. 0.85 for resting map edges). */
  fgAlpha?: number;
  /** Optional `color-mix(in srgb, bgTint bgTintAlpha, bg)` background fill. */
  bgTint?: { token: string; alpha: number };
  minRatio: number;
  where: string;
}

/**
 * Every foreground/background pair used across Portfolio, Inbox, Project Roadmap/List,
 * Library, Report Reader, and shared Marks/Drawers.
 * - Body & small text (11px–15px): >= 4.5:1 (WCAG AA)
 * - Large text (22px), icons, marks, and meaningful borders: >= 3.0:1 (WCAG 1.4.3 / 1.4.11)
 */
const CONTRAST_PAIRS: readonly ContrastPair[] = [
  // Primary ink text on surfaces & soft fills
  { id: '--ink on --bg', fg: '--ink', bg: '--bg', minRatio: 4.5, where: 'Body text, inputs, comment boxes' },
  { id: '--ink on --card', fg: '--ink', bg: '--card', minRatio: 4.5, where: 'Panels, cards, sidebar, drawers' },
  { id: '--ink on --surface-2', fg: '--ink', bg: '--surface-2', minRatio: 4.5, where: 'Active nav rows, Inbox count pill, chips' },
  { id: '--ink on --accent-soft', fg: '--ink', bg: '--accent-soft', minRatio: 4.5, where: 'Selected task row, L3 map report card title' },
  { id: '--ink on --warn-soft', fg: '--ink', bg: '--warn-soft', minRatio: 4.5, where: 'L3 map open decision card title' },
  { id: '--ink on --ok-soft', fg: '--ink', bg: '--ok-soft', minRatio: 4.5, where: 'Chosen decision option card body' },
  { id: '--bg on --ink', fg: '--bg', bg: '--ink', minRatio: 4.5, where: 'Inverted buttons, active tabs, active PhaseMark' },

  // Muted text on surfaces & soft fills
  { id: '--mute on --bg', fg: '--mute', bg: '--bg', minRatio: 4.5, where: 'Section headings, TOC items, task metadata' },
  { id: '--mute on --card', fg: '--mute', bg: '--card', minRatio: 4.5, where: 'Secondary text, nav links, icon buttons' },
  { id: '--mute on --surface-2', fg: '--mute', bg: '--surface-2', minRatio: 4.5, where: 'Table headers, folder/date/location chips, upcoming PhaseMark' },
  { id: '--mute on --ok-soft', fg: '--mute', bg: '--ok-soft', minRatio: 4.5, where: 'Trade-off text on chosen decision option' },
  { id: '--mute on --accent-soft', fg: '--mute', bg: '--accent-soft', minRatio: 4.5, where: 'Done task title / comment count on selected task row' },

  // Faint text & marks on surfaces & selected row
  { id: '--faint on --bg', fg: '--faint', bg: '--bg', minRatio: 4.5, where: 'TOC section labels/numbers, comment timestamps, Library group labels' },
  { id: '--faint on --card', fg: '--faint', bg: '--card', minRatio: 4.5, where: 'Sidebar labels/counts, phase counts, done dates, breadcrumbs' },
  { id: '--faint on --surface-2', fg: '--faint', bg: '--surface-2', minRatio: 4.5, where: 'Group counts, active Portfolio count, L3 file size, InfoPopover icon' },
  { id: '--faint on --accent-soft', fg: '--faint', bg: '--accent-soft', minRatio: 4.5, where: 'Done task due date on selected TaskList row' },

  // Accent text, icons & focus/selection borders
  { id: '--accent on --bg', fg: '--accent', bg: '--bg', minRatio: 4.5, where: 'Links, Comments heading, focus rings, locate ring' },
  { id: '--accent on --card', fg: '--accent', bg: '--card', minRatio: 4.5, where: 'Hover titles, active buttons, selected card borders' },
  { id: '--accent on --surface-2', fg: '--accent', bg: '--surface-2', minRatio: 4.5, where: 'Hover links on rows, selected DecisionRow bar' },
  { id: '--accent on --accent-soft', fg: '--accent', bg: '--accent-soft', minRatio: 4.5, where: 'Selected topic, Sourced/Complete/HeldBy chips, ChangedMark dot' },
  { id: '--bg on --accent', fg: '--bg', bg: '--accent', minRatio: 4.5, where: 'Current StepMark number, checked MultiPicker mark' },

  // OK / success text, chips & marks
  { id: '--ok on --bg', fg: '--ok', bg: '--bg', minRatio: 4.5, where: 'Answered decision icons on task/phase rows' },
  { id: '--ok on --card', fg: '--ok', bg: '--card', minRatio: 4.5, where: 'Nothing waiting, chosen answer label, live ConnectionDot, saved check' },
  { id: '--ok on --surface-2', fg: '--ok', bg: '--surface-2', minRatio: 4.5, where: 'Done TaskStatusMark on hovered rows' },
  { id: '--ok on --ok-soft', fg: '--ok', bg: '--ok-soft', minRatio: 4.5, where: 'On Track / Confirmed / Done / Decided chips, done PhaseMark' },
  { id: '--ok on --accent-soft', fg: '--ok', bg: '--accent-soft', minRatio: 3.0, where: 'Done TaskStatusMark icon on selected task row' },
  { id: '--card on --ok', fg: '--card', bg: '--ok', minRatio: 3.0, where: 'Chosen option check icon badge' },

  // Warning / orange text, waiting number & chips
  { id: '--warn on --bg', fg: '--warn', bg: '--bg', minRatio: 4.5, where: 'Inbox Decisions heading, open decision icons' },
  { id: '--warn on --card', fg: '--warn', bg: '--card', minRatio: 4.5, where: 'Urgent cutoff text/countdown (22px & small), paused ConnectionDot, pinned icon' },
  { id: '--warn on --surface-2', fg: '--warn', bg: '--surface-2', minRatio: 4.5, where: 'Urgent due dates & open decision icons on hovered/selected rows' },
  { id: '--warn on --warn-soft', fg: '--warn', bg: '--warn-soft', minRatio: 4.5, where: 'WaitingCount orange waiting number on fill, Answer/Attention/Draft chips' },
  { id: '--warn on --accent-soft', fg: '--warn', bg: '--accent-soft', minRatio: 4.5, where: 'Urgent DueDateText and stuck icon on selected task row' },

  // Danger / red text, chips & borders
  { id: '--danger on --bg', fg: '--danger', bg: '--bg', minRatio: 4.5, where: 'High priority value, blocked upstream status, error icon' },
  { id: '--danger on --card', fg: '--danger', bg: '--card', minRatio: 4.5, where: 'Blocked counts, past due text, blocked card borders' },
  { id: '--danger on --surface-2', fg: '--danger', bg: '--surface-2', minRatio: 4.5, where: 'Past due text & blocked icons on hovered rows' },
  { id: '--danger on --danger-soft', fg: '--danger', bg: '--danger-soft', minRatio: 4.5, where: 'At Risk / Blocker / past-due DateChip badges, save error icon' },
  { id: '--danger on --accent-soft', fg: '--danger', bg: '--accent-soft', minRatio: 4.5, where: 'Past-due DueDateText on selected task row' },

  // Large text (28px text-title, 22px map phase titles)
  { id: '--ink on --bg (28px title)', fg: '--ink', bg: '--bg', minRatio: 3.0, where: 'Portfolio & Inbox 28px page titles' },
  { id: '--ink on --card (28px title)', fg: '--ink', bg: '--card', minRatio: 3.0, where: 'ProjectHeader 28px title & Portfolio numbers' },
  { id: '--warn on --card (28px waiting number)', fg: '--warn', bg: '--card', minRatio: 3.0, where: 'Portfolio waiting-on-you number' },

  // --line-strong is left as it was: it draws chip and card borders, and darkening it changes the look of every screen.
  // Control borders (inputs, selects, checkboxes) use --line-control, which must reach 3:1 on every surface they sit on.
  { id: '--line-control on --card', fg: '--line-control', bg: '--card', minRatio: 3.0, where: 'Library search box, dropdown buttons in panels' },
  { id: '--line-control on --bg', fg: '--line-control', bg: '--bg', minRatio: 3.0, where: 'Search box and comment text boxes, dropdown search box' },
  { id: '--line-control on --surface-2', fg: '--line-control', bg: '--surface-2', minRatio: 3.0, where: 'Checkbox in a highlighted dropdown row' },

  // Progress bar fill on track (--line in FillOverall)
  { id: '--accent on --line', fg: '--accent', bg: '--line', minRatio: 3.0, where: 'FillOverall progress bar fill on track' },
  { id: '--ok on --line', fg: '--ok', bg: '--line', minRatio: 3.0, where: 'FillOverall completed progress bar fill on track' },

  // Thin working bar track vs fill
  {
    id: '--accent on 18% --accent track (--bg)',
    fg: '--accent',
    bg: '--bg',
    bgTint: { token: '--accent', alpha: 0.18 },
    minRatio: 3.0,
    where: 'ThinBar loading indicator over --bg',
  },
  {
    id: '--accent on 18% --accent track (--card)',
    fg: '--accent',
    bg: '--card',
    bgTint: { token: '--accent', alpha: 0.18 },
    minRatio: 3.0,
    where: 'ThinBar loading indicator over --card',
  },

  // Projects and people have no colour of their own: their icons draw in --mute or --ink
  { id: '--mute on --card (project icon)', fg: '--mute', bg: '--card', minRatio: 3.0, where: 'ProjectIcon in the sidebar, Portfolio and Inbox rows' },
  { id: '--mute on --surface-2 (project icon)', fg: '--mute', bg: '--surface-2', minRatio: 3.0, where: 'ProjectIcon on the selected sidebar row' },
  { id: '--ink on --card (person mark)', fg: '--ink', bg: '--card', minRatio: 3.0, where: 'PersonMark icons in task fields and comments' },
  { id: '--line-strong is a visible ring on --card', fg: '--line-strong', bg: '--card', minRatio: 1.3, where: 'PersonMark circle outline (decorative, the icon carries the meaning)' },

  // The one orange sign: the waiting number, white on a solid orange square
  { id: '--card on --warn', fg: '--card', bg: '--warn', minRatio: 4.5, where: 'WaitingCount number on its solid square (sidebar, top bar, map, Library rows)' },
  { id: '--bg on --warn', fg: '--bg', bg: '--warn', minRatio: 4.5, where: 'WaitingCount on a --bg page' },
  // Status words keep their colour as text and as the small square before them
  { id: '--ok on --card (status square)', fg: '--ok', bg: '--card', minRatio: 3.0, where: 'On Track / Confirmed square mark' },
];

const strippedCss = stripCssComments(indexCss);
const themes: Record<ThemeName, TokenMap> = {
  light: parseColorTokens(extractBlock(strippedCss, ':root')),
  dark: parseColorTokens(extractBlock(strippedCss, 'html.dark')),
};

function computePairRatio(theme: ThemeName, pair: ContrastPair): number {
  const tokens = themes[theme];
  const fgHex = tokens[pair.fg];
  const bgHex = tokens[pair.bg];
  if (!fgHex) throw new Error(`Missing token ${pair.fg} in ${theme} theme`);
  if (!bgHex) throw new Error(`Missing token ${pair.bg} in ${theme} theme`);

  let bgRgb = hexToRgb(bgHex);
  if (pair.bgTint) {
    const tintHex = tokens[pair.bgTint.token];
    if (!tintHex) throw new Error(`Missing tint token ${pair.bgTint.token} in ${theme} theme`);
    bgRgb = compositeOver(hexToRgb(tintHex), bgRgb, pair.bgTint.alpha);
  }

  let fgRgb = hexToRgb(fgHex);
  if (pair.fgAlpha !== undefined && pair.fgAlpha < 1) {
    fgRgb = compositeOver(fgRgb, bgRgb, pair.fgAlpha);
  }

  return contrastRatio(fgRgb, bgRgb);
}

describe('Contrast tokens in apps/web/src/index.css', () => {
  for (const theme of ['light', 'dark'] as const) {
    describe(`${theme} theme`, () => {
      for (const pair of CONTRAST_PAIRS) {
        const ratio = computePairRatio(theme, pair);
        it(`${pair.id} reaches >= ${pair.minRatio}:1 (${ratio.toFixed(2)}:1) — ${pair.where}`, () => {
          expect(
            ratio,
            `${theme} ${pair.id} was ${ratio.toFixed(2)}:1 (expected >= ${pair.minRatio}:1)`,
          ).toBeGreaterThanOrEqual(pair.minRatio);
        });
      }
    });
  }
});

describe('Marks contrast and reduced motion', () => {
  it('FillMark keeps full opacity on empty and partial rings and disables stroke transition under reduced motion', () => {
    const { container: emptyContainer } = render(createElement(FillMark, { answered: 0, total: 4 }));
    const emptyCircle = emptyContainer.querySelector('circle');
    expect(emptyCircle).not.toBeNull();
    expect(emptyCircle?.style.stroke).toBe('var(--faint)');
    expect(emptyCircle?.style.opacity).toBe('');

    const { container: partialContainer } = render(createElement(FillMark, { answered: 2, total: 4 }));
    const circles = partialContainer.querySelectorAll('circle');
    expect(circles.length).toBe(2);
    expect(circles[0]?.style.opacity).toBe('');
    expect(circles[1]?.getAttribute('class')).toContain('motion-reduce:transition-none');
  });
});

describe('Reduced-motion coverage in apps/web/src/index.css', () => {
  it('defines a global @media (prefers-reduced-motion: reduce) rule covering all CSS transitions and animations', () => {
    const mediaMatch = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{([\s\S]*)\}\s*$/m.exec(
      strippedCss,
    );
    expect(mediaMatch, 'Missing @media (prefers-reduced-motion: reduce) block in index.css').not.toBeNull();

    const body = mediaMatch![1]!;
    // Global selector covers all elements and pseudo-elements (Tailwind animate-*, transition*, .ph-icon-btn, etc.)
    expect(body).toMatch(/\*\s*,\s*\*::before\s*,\s*\*::after\s*\{/);
    expect(body).toMatch(/animation-duration\s*:\s*0\.01ms\s*!important/);
    expect(body).toMatch(/animation-iteration-count\s*:\s*1\s*!important/);
    expect(body).toMatch(/transition-duration\s*:\s*0\.01ms\s*!important/);
    expect(body).toMatch(/scroll-behavior\s*:\s*auto\s*!important/);

    // Explicit static fallbacks for keyframe animations in index.css
    expect(body).toMatch(/\.ph-thinbar\s*>\s*span[\s\S]*animation\s*:\s*none\s*!important/);
    expect(body).toMatch(/\.ph-locate-ring[\s\S]*animation\s*:\s*none\s*!important/);
  });
});
