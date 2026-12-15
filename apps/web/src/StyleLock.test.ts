/*
 * Style lock: keeps builders from adding hand-picked colours, sizes, weights, or AI-slop UI tells
 * to the screens.
 *
 * It reads every screen file in apps/web/src (*.tsx, *.ts, *.css; not tests, not a design-study
 * folder) and counts five kinds of style breach:
 *   raw colour     a hex, rgb() or hsl() value outside the token block of index.css
 *   one-off size   a Tailwind bracket value for size, spacing, corner or text size, e.g. w-[240px]
 *   inline literal a style object that sets a colour, fontSize, fontWeight or borderRadius to a
 *                  literal instead of a var(--…) token
 *   font weight    a weight outside 400, 500, 600, 700
 *   ai slop        UI tells from Claude's design review: coloured left accent stripes on cards/bars,
 *                  spaced capitals, pulsing/bouncing dots, stock AI Sparkles chrome, raw drop
 *                  shadows, gradients, or glass backdrop blur
 *
 * Today's values per file are recorded in style-lock.baseline.json. The test fails when a file
 * gains a value it did not have, or a file not in the baseline has any. When a file loses some,
 * the test passes and prints the smaller entry to copy into the baseline.
 *
 * The scanner lives in this test file on purpose: test files are not scanned, so its own patterns
 * and hint words never count against it.
 */
import { describe, expect, it } from 'vitest';

const fsSpecifier = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
  readdirSync: (
    path: string,
    options: { withFileTypes: true },
  ) => Array<{ name: string; isDirectory: () => boolean }>;
};

const SRC = fs.existsSync('src/index.css') ? 'src' : 'apps/web/src';
const BASELINE_FILE = 'style-lock.baseline.json';

export type Rule = 'raw colour' | 'one-off size' | 'inline literal' | 'font weight' | 'ai slop';
const RULES: Rule[] = ['raw colour', 'one-off size', 'inline literal', 'font weight', 'ai slop'];

export interface Hit {
  rule: Rule;
  value: string;
  line: number;
  hint: string;
}

/** Per file, per rule: the values found (a value can repeat). */
export type Baseline = Record<string, Partial<Record<Rule, string[]>>>;

/* ------------------------------------------------------------------------------------------------
 * Allow-list. Keep it short; every entry says why.
 * ---------------------------------------------------------------------------------------------- */
interface AllowEntry {
  what: string;
  reason: string;
  matches: (file: string, hit: Hit, lineText: string, column: number) => boolean;
}

export const ALLOW: AllowEntry[] = [
  {
    what: 'data/reports/*-reports.ts (every rule)',
    reason:
      'Sample reports, written the way an agent writes a report body. They show inside a closed frame with their own colours; the report checker judges them, not this lock.',
    matches: (file) => /^data\/reports\/[^/]+-reports\.ts$/.test(file),
  },
  {
    what: 'data/reports/report-frame-shell.ts, raw colours in --name: value declarations only',
    reason:
      "The report frame's own copy of the colour tokens. A report shows in a closed frame that cannot read the app's variables, so the tokens are repeated there.",
    matches: (file, hit, lineText, column) =>
      file === 'data/reports/report-frame-shell.ts' &&
      hit.rule === 'raw colour' &&
      /^\s*--[\w-]+\s*:/.test(lineText.slice(0, column).split(/[;{]/).pop() ?? ''),
  },
  {
    what: 'min-h-[44px] and min-w-[44px]',
    reason:
      'The 44 px answer row (and its touch target) is a settled size in the design rules; it has no token yet.',
    matches: (_file, hit) => hit.rule === 'one-off size' && /^min-[hw]-\[44px\]$/.test(hit.value),
  },
  {
    what: 'pages/ReportReaderPage.tsx, left border on active TOC heading link',
    reason:
      'Active section rail in the report Table of Contents marks reading position along the left TOC hairline, not a decorative card stripe.',
    matches: (file, hit, lineText) =>
      file === 'pages/ReportReaderPage.tsx' &&
      hit.rule === 'ai slop' &&
      ((hit.value === 'border-l-2' &&
        lineText.includes('h-ctl-sm w-full cursor-pointer items-center gap-2 border-l-2')) ||
        (hit.value === 'borderLeftColor' &&
          lineText.includes("borderLeftColor: isActive ? 'var(--accent)' : 'transparent'"))),
  },
  {
    what: 'components/SourceFileModal.tsx, left border on rendered Markdown blockquote',
    reason:
      'Standard typographic blockquote rule when previewing Markdown source files inside the file modal.',
    matches: (file, hit, lineText) =>
      file === 'components/SourceFileModal.tsx' &&
      hit.rule === 'ai slop' &&
      hit.value === 'border-l-2' &&
      lineText.includes('my-4 border-l-2 pl-4'),
  },
  {
    what: 'data/reports/report-frame-shell.ts, legacy uppercase CSS inside closed report iframe',
    reason:
      'Legacy iframe stylesheet kept for pre-Swiss sample reports; new reports are linted separately by lintVisualReportHtml.',
    matches: (file, hit) =>
      file === 'data/reports/report-frame-shell.ts' &&
      hit.rule === 'ai slop' &&
      hit.value === 'spaced capitals',
  },
];

/* ------------------------------------------------------------------------------------------------
 * Hints: the token to use instead.
 * ---------------------------------------------------------------------------------------------- */
const TEXT_SIZES: Record<number, string> = {
  11: 'text-small',
  13: 'text-body',
  15: 'text-lead',
  28: 'text-title',
};
const TEXT_HINT = 'text-small (11 px), text-body (13 px), text-lead (15 px) or text-title (28 px)';
const RADIUS_HINT = 'rounded-ctl (2 px, buttons, fields, menus) or rounded-box (0 px, panels)';
const WEIGHT_HINT = 'font-normal (400), font-medium (500), font-semibold (600) or font-bold (700)';
const WEIGHT_CLASS: Record<number, string> = {
  400: 'font-normal',
  500: 'font-medium',
  600: 'font-semibold',
  700: 'font-bold',
};
const ALLOWED_WEIGHTS = new Set([400, 500, 600, 700]);

let tokenByHex: Map<string, string> | null = null;
function colourTokens(): Map<string, string> {
  if (tokenByHex) return tokenByHex;
  tokenByHex = new Map();
  const css = fs.readFileSync(`${SRC}/index.css`, 'utf8');
  const root = /(?:^|\n)\s*:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  for (const m of root.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    if (!tokenByHex.has(m[2]!.toLowerCase())) tokenByHex.set(m[2]!.toLowerCase(), m[1]!);
  }
  return tokenByHex;
}

function colourHint(value: string): string {
  const hex = value.toLowerCase();
  const full = /^#[0-9a-f]{3}$/.test(hex)
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const token = colourTokens().get(full);
  if (token) return `var(${token}) (same colour in light mode, and it follows dark mode)`;
  if (/^rgba?\(\s*0[\s,]+0[\s,]+0\b/.test(hex) || /^rgba?\(/.test(hex)) {
    return 'var(--shadow-card) for a shadow, or a colour token from index.css such as var(--ink), var(--line) or var(--card); add a new token to index.css if none fits';
  }
  return 'a colour token from index.css such as var(--ink), var(--mute), var(--line), var(--card), var(--accent) or var(--warn); add a new token to index.css if none fits';
}

function sizeHint(value: string): string {
  const open = value.indexOf('[');
  const prefix = value.slice(0, open - 1).replace(/^(?:[a-z-]+:)*/, '');
  const inner = value.slice(open + 1, -1);
  const px = /^(\d+(?:\.\d+)?)px$/.exec(inner)?.[1];
  const n =
    px === undefined ? (/^\d+(?:\.\d+)?$/.test(inner) ? Number(inner) : undefined) : Number(px);
  if (prefix === 'text' || prefix === 'leading') {
    if (n !== undefined && TEXT_SIZES[n]) return TEXT_SIZES[n]!;
    return TEXT_HINT;
  }
  if (prefix.startsWith('rounded')) {
    const side = prefix.slice('rounded'.length);
    if (n === 2) return `rounded${side}-ctl`;
    if (n === 0) return `rounded${side}-box`;
    return RADIUS_HINT;
  }
  if ((prefix === 'h' || prefix === 'min-h' || prefix === 'size') && (n === 28 || n === 32)) {
    return `${prefix}-${n === 28 ? 'ctl-sm' : 'ctl'} (the shared control height)`;
  }
  if (n !== undefined && n % 4 === 0) return `${prefix}-${n / 4} (the Tailwind step for ${n} px)`;
  return 'a Tailwind step (multiples of 4 px, e.g. w-60 = 240 px) or a shared token from index.css';
}

/* ------------------------------------------------------------------------------------------------
 * Scanner.
 * ---------------------------------------------------------------------------------------------- */
const HEX = /(?<![\w&#/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FUNC_COLOUR = /\b(?:rgba?|hsla?)\([^()]*\)/g;
const SIZE_PREFIX =
  'text|leading|w|h|size|min-w|max-w|min-h|max-h|basis|p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|rounded(?:-[a-z]{1,2})?';
const BRACKET = new RegExp(
  `(?<![\\w-])((?:[a-z-]+:)*-?(?:${SIZE_PREFIX})-\\[[^\\]\\s"'\`]+\\])`,
  'g',
);
const COLOUR_KEYS =
  /^(?:color|background|backgroundColor|border(?:Top|Right|Bottom|Left)?Color|outlineColor)$/;
const INLINE_PROP =
  /(?<![\w.$-])(color|background|backgroundColor|border(?:Top|Right|Bottom|Left)?Color|outlineColor|fontSize|fontWeight|borderRadius)\s*:\s*/g;
const KEYWORDS = new Set([
  'transparent',
  'currentcolor',
  'inherit',
  'initial',
  'unset',
  'none',
  '',
]);

function blankTokenBlocks(css: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  return css
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(?:@theme|:root|html\.dark)\s*\{[^}]*\}/g, blank);
}

/** Blanks JS/TS/CSS/JSX comments while preserving newlines so hit line numbers stay exact. */
function blankCommentsPreserveLines(source: string): string {
  const out = source.split('');
  let quote: string | null = null;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i]!;
    const next = out[i + 1];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < out.length) {
        if (out[i] === '*' && out[i + 1] === '/') {
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 1;
          break;
        }
        if (out[i] !== '\n') out[i] = ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < out.length && out[i] !== '\n') {
        out[i] = ' ';
        i += 1;
      }
    }
  }
  return out.join('');
}

function isPositiveCssSpacing(rawVal: string): boolean {
  const v = rawVal.trim().toLowerCase();
  if (!v || v === 'normal' || v === 'inherit' || v === 'initial' || v === 'unset') return false;
  const numMatch = /^([+-]?\d*\.?\d+)(?:px|em|rem|ch|%)?$/.exec(v);
  if (!numMatch) return false;
  return Number.parseFloat(numMatch[1]!) > 0;
}

function isEmphasizedBorderWidth(rawVal: string): boolean {
  const v = rawVal.trim().toLowerCase().replace(/^['"`]|['"`]$/g, '');
  if (!v || v === '0' || v === 'none' || v === 'inherit' || v === 'initial' || v === 'unset') {
    return false;
  }
  const pxMatch = /^(\d*\.?\d+)(?:px)?$/.exec(v);
  if (pxMatch) return Number.parseFloat(pxMatch[1]!) >= 2;
  const remMatch = /^(\d*\.?\d+)(?:rem|em)$/.exec(v);
  if (remMatch) return Number.parseFloat(remMatch[1]!) >= 0.125;
  return v === 'medium' || v === 'thick';
}

/** The expression after `key:` up to the next , ; or } at bracket depth 0. */
function readExpression(src: string, from: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < src.length && i < from + 300; i += 1) {
    const ch = src[i]!;
    if (quote) {
      if (ch === quote && src[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return src.slice(from, i);
      depth -= 1;
    } else if ((ch === ',' || ch === ';') && depth === 0) return src.slice(from, i);
  }
  return src.slice(from, from + 300);
}

/** True when the literal at expr[at, at+len) is one side of a ===, !==, == or != comparison. */
function isComparedOperand(expr: string, at: number, len: number): boolean {
  return /[!=]==?\s*$/.test(expr.slice(0, at)) || /^\s*[!=]==?/.test(expr.slice(at + len));
}

function lineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i += 1) if (src[i] === '\n') starts.push(i + 1);
  return starts;
}

export function scanSource(file: string, source: string): Hit[] {
  const src = file === 'index.css' ? blankTokenBlocks(source) : source;
  const starts = lineStarts(src);
  const lines = source.split('\n');
  const raw: Array<{ hit: Omit<Hit, 'line'>; index: number }> = [];

  for (const m of src.matchAll(HEX))
    raw.push({ index: m.index!, hit: { rule: 'raw colour', value: m[0], hint: colourHint(m[0]) } });
  for (const m of src.matchAll(FUNC_COLOUR))
    raw.push({ index: m.index!, hit: { rule: 'raw colour', value: m[0], hint: colourHint(m[0]) } });

  for (const m of src.matchAll(BRACKET)) {
    const value = m[1]!;
    const inner = value.slice(value.indexOf('[') + 1, -1);
    if (!/\d(?:px|rem|em)\b|^\d+(?:\.\d+)?$/.test(inner)) continue; // var(--…), %, vh: not a one-off size
    raw.push({ index: m.index!, hit: { rule: 'one-off size', value, hint: sizeHint(value) } });
  }

  // Font weights: Tailwind classes, CSS declarations (also inside strings) and style objects.
  for (const m of src.matchAll(
    /(?<![\w-])font-(thin|extralight|light|extrabold|black|\[[^\]]+\])(?![\w-])/g,
  )) {
    raw.push({ index: m.index!, hit: { rule: 'font weight', value: m[0], hint: WEIGHT_HINT } });
  }
  for (const m of src.matchAll(/font-weight\s*:\s*(\d+|bolder|lighter)/g)) {
    if (ALLOWED_WEIGHTS.has(Number(m[1]))) continue;
    raw.push({ index: m.index!, hit: { rule: 'font weight', value: m[0], hint: WEIGHT_HINT } });
  }

  if (/\.tsx?$/.test(file)) {
    for (const m of src.matchAll(INLINE_PROP)) {
      const key = m[1]!;
      const start = m.index! + m[0].length;
      const expr = readExpression(src, start);
      if (/^(?:string|number)\b/.test(expr.trim())) continue; // a type, not a value
      const isColour = COLOUR_KEYS.test(key);
      for (const s of expr.matchAll(/'([^']*)'|"([^"]*)"|`([^`$]*)`/g)) {
        const text = s[1] ?? s[2] ?? s[3] ?? '';
        if (isComparedOperand(expr, s.index!, s[0].length)) continue; // state === 'open' ? … : …
        if (KEYWORDS.has(text.toLowerCase()) || text.includes('var(--')) continue;
        if (new RegExp(HEX.source).test(text) || new RegExp(FUNC_COLOUR.source).test(text))
          continue; // counted as raw colour
        const hint = isColour
          ? colourHint(text)
          : key === 'fontSize'
            ? `the class ${TEXT_HINT}`
            : key === 'fontWeight'
              ? `the class ${WEIGHT_HINT}`
              : `the class ${RADIUS_HINT}`;
        raw.push({
          index: start + s.index!,
          hit: { rule: 'inline literal', value: `${key}: '${text}'`, hint },
        });
      }
      if (!isColour) {
        const noStrings = expr.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, (q) => ' '.repeat(q.length));
        for (const d of noStrings.matchAll(/(?<![\w.$])\d+(?:\.\d+)?(?![\w.])/g)) {
          if (isComparedOperand(noStrings, d.index!, d[0].length)) continue;
          const n = Number(d[0]);
          const hint =
            key === 'fontSize'
              ? TEXT_SIZES[n]
                ? `the class ${TEXT_SIZES[n]}`
                : `the class ${TEXT_HINT}`
              : key === 'fontWeight'
                ? WEIGHT_CLASS[n]
                  ? `the class ${WEIGHT_CLASS[n]}`
                  : `the class ${WEIGHT_HINT}`
                : n === 2
                  ? 'the class rounded-ctl'
                  : n === 0
                    ? 'the class rounded-box'
                    : `the class ${RADIUS_HINT}`;
          raw.push({
            index: start + d.index!,
            hit: { rule: 'inline literal', value: `${key}: ${d[0]}`, hint },
          });
          if (key === 'fontWeight' && !ALLOWED_WEIGHTS.has(n)) {
            raw.push({
              index: start + d.index!,
              hit: { rule: 'font weight', value: `fontWeight: ${d[0]}`, hint: WEIGHT_HINT },
            });
          }
        }
      }
    }
  }

  // Anti-AI-slop UI tells (from Claude's UI design review & Pharos design rules)
  const slopSrc = blankCommentsPreserveLines(src);
  const isCssFile = /\.css$/.test(file);

  // 1. Emphasized left accent stripes: Tailwind utilities, React inline style props, and CSS rules
  const scanClassUtilities = (text: string, baseIndex: number) => {
    for (const m of text.matchAll(/(?<![\w-])(border-l-(?:[248]|\[[^\]]+\]))(?![\w-])/g)) {
      const inner = /\[([^\]]+)\]/.exec(m[1]!)?.[1];
      if (inner !== undefined && !isEmphasizedBorderWidth(inner)) continue;
      raw.push({
        index: baseIndex + m.index!,
        hit: {
          rule: 'ai slop',
          value: m[1]!,
          hint: 'a quiet uniform 1px border (or ph-map-card top rule on map cards) without an emphasized left accent bar',
        },
      });
    }
    for (const m of text.matchAll(/(?<![\w-])(animate-(?:ping|bounce|pulse))(?![\w-])/g)) {
      raw.push({
        index: baseIndex + m.index!,
        hit: {
          rule: 'ai slop',
          value: m[1]!,
          hint: 'a calm static .ph-status square or WorkingSign (no infinite pulsing/bouncing dots)',
        },
      });
    }
    for (const m of text.matchAll(
      /(?<![\w-])(shadow-(?:md|lg|xl|2xl|\[[^\]]+\])|bg-(?:gradient|linear|radial|conic)(?:-[a-z0-9[\]-]+)?|backdrop-blur(?:-[a-z0-9[\]]+)?)(?![\w-])/g,
    )) {
      if (m[1] === 'shadow-[none]') continue;
      raw.push({
        index: baseIndex + m.index!,
        hit: {
          rule: 'ai slop',
          value: m[1]!,
          hint: 'ph-pop for floating popovers/menus, or flat opaque surfaces and hairline rules for cards/bars',
        },
      });
    }
    for (const m of text.matchAll(
      /(?:\buppercase\b[^\n"'`]*\btracking-(?:wide|wider|widest|\[[^\]]+\])|\btracking-(?:wide|wider|widest|\[[^\]]+\])[^\n"'`]*\buppercase\b)/gi,
    )) {
      const bracketTrack = /tracking-\[([^\]]+)\]/i.exec(m[0])?.[1];
      if (bracketTrack !== undefined && !isPositiveCssSpacing(bracketTrack)) continue;
      raw.push({
        index: baseIndex + m.index!,
        hit: {
          rule: 'ai slop',
          value: 'spaced capitals',
          hint: 'sentence-case headings with .ph-heading (never small tracked capitals)',
        },
      });
    }
  };

  if (isCssFile) {
    scanClassUtilities(slopSrc, 0);
  } else {
    // Parse className="..." / className='...' / balanced className={...} expressions
    // (handling nested `${...}` template braces cleanly without prematurely stopping at `}`).
    const attrRe = /\bclassName\s*=\s*/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(slopSrc)) !== null) {
      const start = m.index + m[0].length;
      const open = slopSrc[start];
      if (open === '"' || open === "'") {
        let i = start + 1;
        while (i < slopSrc.length && slopSrc[i] !== open) {
          if (slopSrc[i] === '\\') i += 1;
          i += 1;
        }
        scanClassUtilities(slopSrc.slice(start + 1, i), start + 1);
      } else if (open === '{') {
        let depth = 1;
        let quote: string | null = null;
        let i = start + 1;
        while (i < slopSrc.length && depth > 0) {
          const ch = slopSrc[i]!;
          if (quote) {
            if (ch === '\\') {
              i += 2;
              continue;
            }
            if (quote === '`' && ch === '$' && slopSrc[i + 1] === '{') {
              // Template interpolation: track inner brace depth until matching `}`
              let tplDepth = 1;
              i += 2;
              while (i < slopSrc.length && tplDepth > 0) {
                if (slopSrc[i] === '{') tplDepth += 1;
                else if (slopSrc[i] === '}') tplDepth -= 1;
                i += 1;
              }
              continue;
            }
            if (ch === quote) quote = null;
            i += 1;
            continue;
          }
          if (ch === "'" || ch === '"' || ch === '`') quote = ch;
          else if (ch === '{') depth += 1;
          else if (ch === '}') depth -= 1;
          i += 1;
        }
        scanClassUtilities(slopSrc.slice(start + 1, i - 1), start + 1);
      }
    }
  }

  // Inline React borderLeft* properties (ignore resets like `0`, `'0px'`, `'none'`, `'transparent'`)
  if (/\.tsx?$/.test(file)) {
    for (const m of slopSrc.matchAll(/(?<![\w.$-])(borderLeftColor|borderLeftWidth|borderLeft)\s*:\s*/g)) {
      const prop = m[1]!;
      const exprStart = m.index! + m[0].length;
      const expr = readExpression(slopSrc, exprStart).trim();
      if (/^(?:string|number)\b/.test(expr)) continue;
      const unquoted = expr.replace(/^['"`]|['"`]$/g, '').trim().toLowerCase();
      if (
        unquoted === '0' ||
        unquoted === '0px' ||
        unquoted === 'none' ||
        unquoted === 'transparent' ||
        unquoted === 'inherit' ||
        unquoted === 'initial' ||
        unquoted === 'unset'
      ) {
        continue;
      }
      if (prop === 'borderLeftWidth' && !isEmphasizedBorderWidth(expr)) {
        // Only flag emphasized widths (>= 2px or dynamic non-zero expressions); ignore `0` / `'1px'`
        if (/^['"`]?\d*\.?\d+(?:px|rem|em)?['"`]?$/.test(expr)) continue;
      }
      if (prop === 'borderLeft') {
        const widthToken = /\b(\d*\.?\d+(?:px|rem|em))\b/i.exec(unquoted)?.[1];
        if (widthToken && !isEmphasizedBorderWidth(widthToken)) continue;
      }
      raw.push({
        index: m.index!,
        hit: {
          rule: 'ai slop',
          value: prop,
          hint: 'a uniform borderColor or .ph-status square mark instead of an emphasized left stripe',
        },
      });
    }
    for (const m of slopSrc.matchAll(/<Sparkles\b/g)) {
      raw.push({
        index: m.index!,
        hit: {
          rule: 'ai slop',
          value: '<Sparkles',
          hint: 'plain text or a specific functional icon (avoid the stock AI sparkle mark)',
        },
      });
    }
  }

  // CSS blocks (both `.css` files and inline CSS strings): check border-left stripes & multiline spaced capitals in either order
  for (const m of slopSrc.matchAll(/\bborder-left\s*:\s*([^;}\n]+)/gi)) {
    const val = m[1]!.trim();
    const widthToken = /\b(\d*\.?\d+(?:px|rem|em))\b/i.exec(val)?.[1];
    if (widthToken && isEmphasizedBorderWidth(widthToken)) {
      raw.push({
        index: m.index!,
        hit: {
          rule: 'ai slop',
          value: 'border-left',
          hint: 'a quiet uniform 1px border without a thick left accent stripe',
        },
      });
    }
  }
  for (const m of slopSrc.matchAll(/\{([^{}]+)\}/g)) {
    const block = m[1]!;
    if (!/\btext-transform\s*:\s*uppercase\b/i.test(block)) continue;
    const ls = /\bletter-spacing\s*:\s*([^;}\n]+)/i.exec(block);
    if (ls && isPositiveCssSpacing(ls[1]!)) {
      raw.push({
        index: m.index! + Math.max(0, block.indexOf(ls[0])),
        hit: {
          rule: 'ai slop',
          value: 'spaced capitals',
          hint: 'sentence-case headings with .ph-heading (never small tracked capitals)',
        },
      });
    }
  }

  const hits: Hit[] = [];
  for (const { hit, index } of raw) {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1]! <= index) line += 1;
    const lineText = lines[line] ?? '';
    const trimmed = lineText.trimStart();
    if (
      /\.tsx?$/.test(file) &&
      (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
    )
      continue;
    const full: Hit = { ...hit, line: line + 1 };
    if (ALLOW.some((a) => a.matches(file, full, lineText, index - starts[line]!))) continue;
    hits.push(full);
  }
  return hits.sort((a, b) => a.line - b.line);
}

function listFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === 'design-study' || entry.name === 'node_modules') continue;
      out.push(...listFiles(`${dir}/${entry.name}`, relPath));
    } else if (/\.(?:tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(relPath);
    }
  }
  return out.sort();
}

export function scanAll(): Record<string, Hit[]> {
  const result: Record<string, Hit[]> = {};
  for (const file of listFiles(SRC)) {
    const hits = scanSource(file, fs.readFileSync(`${SRC}/${file}`, 'utf8'));
    if (hits.length) result[file] = hits;
  }
  return result;
}

export function toBaseline(scan: Record<string, Hit[]>): Baseline {
  const out: Baseline = {};
  for (const file of Object.keys(scan).sort()) {
    const entry: Partial<Record<Rule, string[]>> = {};
    for (const rule of RULES) {
      const values = scan[file]!.filter((h) => h.rule === rule)
        .map((h) => h.value)
        .sort();
      if (values.length) entry[rule] = values;
    }
    out[file] = entry;
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Compare against the baseline.
 * ---------------------------------------------------------------------------------------------- */
export function compare(
  scan: Record<string, Hit[]>,
  baseline: Baseline,
): { failures: string[]; notes: string[] } {
  const failures: string[] = [];
  const notes: string[] = [];
  const files = new Set([...Object.keys(scan), ...Object.keys(baseline)]);
  for (const file of [...files].sort()) {
    const hits = scan[file] ?? [];
    for (const rule of RULES) {
      const now = hits.filter((h) => h.rule === rule);
      const allowed = [...(baseline[file]?.[rule] ?? [])];
      if (now.length > allowed.length) {
        // Name the values that are new: everything not matched one-for-one by the baseline.
        const left = [...allowed];
        const added = now.filter((h) => {
          const i = left.indexOf(h.value);
          if (i >= 0) {
            left.splice(i, 1);
            return false;
          }
          return true;
        });
        const shown = added.length ? added : now;
        const head = baseline[file]
          ? `${file} now has ${now.length} ${rule} value${now.length === 1 ? '' : 's'}; the baseline allows ${allowed.length}.`
          : `${file} is not in the style lock baseline, so it may have no ${rule} values; it has ${now.length}.`;
        failures.push(
          [
            head,
            ...shown.map((h) => `  line ${h.line}: ${h.value}  ->  use ${h.hint} instead.`),
          ].join('\n'),
        );
      } else if (now.length < allowed.length) {
        const values = now.map((h) => h.value).sort();
        notes.push(
          `${file} has ${allowed.length - now.length} fewer ${rule} value${allowed.length - now.length === 1 ? '' : 's'} than the baseline (${now.length} now, ${allowed.length} recorded). Good. Lower the baseline: in src/${BASELINE_FILE} set "${file}" -> "${rule}" to ${JSON.stringify(values)}${values.length ? '' : ' (or remove the key)'}.`,
        );
      }
    }
  }
  return { failures, notes };
}

function readBaseline(): Baseline | null {
  const path = `${SRC}/${BASELINE_FILE}`;
  if (!fs.existsSync(path)) return null;
  return JSON.parse(fs.readFileSync(path, 'utf8')) as Baseline;
}

function totals(scan: Record<string, Hit[]>): Record<Rule, number> {
  const t = {
    'raw colour': 0,
    'one-off size': 0,
    'inline literal': 0,
    'font weight': 0,
    'ai slop': 0,
  } as Record<Rule, number>;
  for (const hits of Object.values(scan)) for (const h of hits) t[h.rule] += 1;
  return t;
}

/* ------------------------------------------------------------------------------------------------
 * Tests.
 * ---------------------------------------------------------------------------------------------- */
describe('style lock', () => {
  it('no screen file gains a raw colour, one-off size, inline literal, odd font weight, or AI-slop tell', () => {
    const scan = scanAll();
    const baseline = readBaseline();
    if (!baseline) {
      throw new Error(
        `No style lock baseline at src/${BASELINE_FILE}. Today's values, to save there:\n${JSON.stringify(toBaseline(scan), null, 2)}`,
      );
    }
    const { failures, notes } = compare(scan, baseline);
    const t = totals(scan);
    console.info(
      `Style lock: ${t['raw colour']} raw colours, ${t['one-off size']} one-off sizes, ${t['inline literal']} inline literals, ${t['font weight']} odd font weights, ${t['ai slop']} AI-slop tells in ${Object.keys(scan).length} files.`,
    );
    for (const note of notes) console.warn(note);
    if (failures.length) {
      throw new Error(
        `The style lock found new hand-picked styles. Use the shared tokens instead (see the comment at the top of src/index.css):\n\n${failures.join('\n\n')}\n`,
      );
    }
  });

  it('the app build never reads this file, so its example classes add no CSS', () => {
    const css = fs.readFileSync(`${SRC}/index.css`, 'utf8');
    expect(css).toContain(`@source not './StyleLock.test.ts';`);
  });

  it('every baseline entry still names a real file', () => {
    const baseline = readBaseline() ?? {};
    const missing = Object.keys(baseline).filter((file) => !fs.existsSync(`${SRC}/${file}`));
    expect(missing, `Remove these files from src/${BASELINE_FILE}; they no longer exist`).toEqual(
      [],
    );
  });

  it('a new file with any hit fails, naming the file, line, value and token', () => {
    const scan = {
      'components/New.tsx': scanSource(
        'components/New.tsx',
        `<div className="text-[13px] w-[240px]" style={{ color: '#ffffff' }} />`,
      ),
    };
    const { failures } = compare(scan, {});
    const text = failures.join('\n');
    expect(text).toContain('components/New.tsx is not in the style lock baseline');
    expect(text).toContain('line 1: text-[13px]  ->  use text-body instead.');
    expect(text).toContain(
      'line 1: w-[240px]  ->  use w-60 (the Tailwind step for 240 px) instead.',
    );
    // White is the page and the panel colour; the first token with that value is named
    expect(text).toContain('line 1: #ffffff  ->  use var(--bg)');
  });

  it('a rising count fails and names only the new value', () => {
    const before = `<p className="rounded-[3px]" />`;
    const after = `<p className="rounded-[3px]" />\n<p className="rounded-[2px] h-[32px]" />`;
    const baseline = toBaseline({ 'components/X.tsx': scanSource('components/X.tsx', before) });
    const { failures } = compare(
      { 'components/X.tsx': scanSource('components/X.tsx', after) },
      baseline,
    );
    const text = failures.join('\n');
    expect(text).toContain(
      'components/X.tsx now has 3 one-off size values; the baseline allows 1.',
    );
    expect(text).toContain('line 2: rounded-[2px]  ->  use rounded-ctl instead.');
    expect(text).toContain('line 2: h-[32px]  ->  use h-ctl (the shared control height) instead.');
    expect(text).not.toContain('line 1: rounded-[3px]');
  });

  it('a falling count passes and prints how to lower the baseline', () => {
    const baseline: Baseline = {
      'components/X.tsx': { 'raw colour': ['#fff', 'rgb(0 0 0 / 0.14)'] },
    };
    const scan = {
      'components/X.tsx': scanSource('components/X.tsx', `const a = { color: '#fff' };`),
    };
    const { failures, notes } = compare(scan, baseline);
    expect(failures).toEqual([]);
    expect(notes.join('\n')).toContain('Lower the baseline');
    expect(notes.join('\n')).toContain('"components/X.tsx" -> "raw colour" to ["#fff"]');
  });

  it('counts inline literals and odd weights, but not tokens, keywords, positions or animation options', () => {
    const counted = scanSource(
      'components/Y.tsx',
      [
        `<b style={{ fontSize: 12, fontWeight: isSel ? 650 : undefined, borderRadius: '4px', color: 'white' }} />`,
        `<i className="font-light" />`,
      ].join('\n'),
    );
    expect(counted.map((h) => `${h.rule}: ${h.value}`)).toEqual([
      'inline literal: fontSize: 12',
      'inline literal: fontWeight: 650',
      'font weight: fontWeight: 650',
      "inline literal: borderRadius: '4px'",
      "inline literal: color: 'white'",
      'font weight: font-light',
    ]);
    const ignored = scanSource(
      'components/Z.tsx',
      [
        `<p className="text-[var(--mute)] bg-[var(--surface-2)] max-w-[40%] max-h-[88vh] text-small font-semibold" />`,
        `<div style={{ left: r.x, top: r.y, width: r.w, height: r.h, opacity: 0.28 }} />`,
        `<div style={{ color: tone.fg, background: isSel ? 'var(--accent)' : 'transparent', borderTopColor: 'transparent' }} />`,
        `<div style={{ color: state === 'open' ? DECISION_TONE.fg : 'var(--faint)', fontWeight: level === 2 ? WEIGHT : undefined }} />`,
        `el.animate(frames, { duration: LAYER_MOVE_MS, easing: EASE_OUT_CSS, fill: 'forwards' });`,
        `type Look = { color: string; fontWeight: number };`,
        `// an old note about #fff and text-[11px]`,
        `<a href="#top" />`,
      ].join('\n'),
    );
    expect(ignored).toEqual([]);
  });

  it('allows only the listed exceptions, each with a reason', () => {
    expect(ALLOW.map((a) => a.what)).toEqual([
      'data/reports/*-reports.ts (every rule)',
      'data/reports/report-frame-shell.ts, raw colours in --name: value declarations only',
      'min-h-[44px] and min-w-[44px]',
      'pages/ReportReaderPage.tsx, left border on active TOC heading link',
      'components/SourceFileModal.tsx, left border on rendered Markdown blockquote',
      'data/reports/report-frame-shell.ts, legacy uppercase CSS inside closed report iframe',
    ]);
    for (const a of ALLOW) expect(a.reason.length).toBeGreaterThan(30);
    expect(
      scanSource('data/reports/sample-reports.ts', `const css = 'color:#123456; font-weight:650';`),
    ).toEqual([]);
    expect(
      scanSource('data/reports/report-frame-shell.ts', `:root{ --ink:#111315; --line:#e2e2dc; }`),
    ).toEqual([]);
    expect(
      scanSource('data/reports/report-frame-shell.ts', `a{ color:#111315 }`).map((h) => h.value),
    ).toEqual(['#111315']);
    expect(scanSource('components/R.tsx', `<li className="min-h-[44px] min-w-[44px]" />`)).toEqual(
      [],
    );
    expect(
      scanSource(
        'index.css',
        `:root { --ink: #111315; }\n.x { box-shadow: 0 4px 12px rgb(0 0 0 / 0.12); }`,
      ).map((h) => h.value),
    ).toEqual(['rgb(0 0 0 / 0.12)']);
  });

  it('flags Claude UI review AI-slop tells (left accent bars, spaced capitals, pulsing dots, sparkles, shadows/blur/gradients) without false positives on resets or prose', () => {
    const slop = scanSource(
      'components/SlopCard.tsx',
      [
        `<section className="rounded-box border border-l-2 shadow-lg shadow-[0_4px_12px_black] backdrop-blur-sm bg-linear-to-r bg-radial" style={{ borderLeftColor: 'var(--accent)', borderLeft: '3px solid var(--accent)' }}>`,
        `  <span className="uppercase tracking-wider">STATUS</span>`,
        `  <span className="animate-ping" />`,
        `  <Sparkles className="h-4 w-4" />`,
        `</section>`,
      ].join('\n'),
    );
    expect(slop.filter((h) => h.rule === 'ai slop').map((h) => h.value)).toEqual([
      'border-l-2',
      'shadow-lg',
      'shadow-[0_4px_12px_black]',
      'backdrop-blur-sm',
      'bg-linear-to-r',
      'bg-radial',
      'borderLeftColor',
      'borderLeft',
      'spaced capitals',
      'animate-ping',
      '<Sparkles',
    ]);

    // Multiline CSS with reversed declaration order and thick border-left stripe
    const cssSlop = scanSource(
      'components/Slop.css',
      [
        `.card {`,
        `  letter-spacing: 0.08em;`,
        `  text-transform: uppercase;`,
        `  border-left: 3px solid var(--accent);`,
        `}`,
      ].join('\n'),
    );
    expect(cssSlop.filter((h) => h.rule === 'ai slop').map((h) => h.value)).toEqual([
      'spaced capitals',
      'border-left',
    ]);

    // Interpolated template className={`${base} shadow-lg`} must still be scanned past `${...}`
    const interpSlop = scanSource(
      'components/InterpSlop.tsx',
      `<div className={\`\${base} shadow-lg border-l-2\`} />`,
    );
    expect(interpSlop.filter((h) => h.rule === 'ai slop').map((h) => h.value)).toEqual([
      'border-l-2',
      'shadow-lg',
    ]);

    // Scoped allow-list still blocks new left stripes added elsewhere in ReportReaderPage.tsx
    const newStripeInReader = scanSource(
      'pages/ReportReaderPage.tsx',
      `<div className="border-l-2 px-3" style={{ borderLeftColor: 'var(--accent)' }} />`,
    );
    expect(newStripeInReader.filter((h) => h.rule === 'ai slop').map((h) => h.value)).toEqual([
      'border-l-2',
      'borderLeftColor',
    ]);

    // Negative fixtures: resets, zero spacing, comments, and prose copy are clean
    const clean = scanSource(
      'components/CleanCard.tsx',
      [
        `{/* Do not use border-l-2 or animate-ping or shadow-lg */}`,
        `<section className="rounded-box border px-3 py-2 ph-pop" style={{ borderColor: 'var(--line)', borderLeftWidth: 0, borderLeft: 'none', background: 'var(--surface-2)' }}>`,
        `  <span className="ph-status" style={{ color: 'var(--accent)' }}>Updated</span>`,
        `  <p>Avoid border-l-2 and animate-ping in new UI components.</p> // shadow-lg comment`,
        `</section>`,
      ].join('\n'),
    );
    expect(clean.filter((h) => h.rule === 'ai slop')).toEqual([]);

    const zeroTrackingCss = scanSource(
      'components/ZeroTrack.css',
      `.label { text-transform: uppercase; letter-spacing: 0; border-left: 1px solid var(--line); }`,
    );
    expect(zeroTrackingCss.filter((h) => h.rule === 'ai slop')).toEqual([]);
  });
});
