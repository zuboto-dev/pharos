#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, '..');
const tmpDir = join(desktopRoot, 'dist', '.preload-tmp');
const compiledPreload = join(tmpDir, 'preload.js');
const targetPreload = join(desktopRoot, 'dist', 'preload.cjs');

if (!existsSync(compiledPreload)) {
  throw new Error(`Expected compiled preload script at ${compiledPreload}`);
}

const source = readFileSync(compiledPreload, 'utf8');
if (/\bexports\b|\bimport\s|\bexport\s/.test(source)) {
  throw new Error(
    'Compiled sandboxed preload script must not reference CommonJS exports or ESM import/export syntax.',
  );
}

writeFileSync(targetPreload, source, 'utf8');
rmSync(tmpDir, { recursive: true, force: true });
