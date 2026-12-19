import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const serverTarget = `http://127.0.0.1:${process.env['PHAROS_PORT'] ?? '4310'}`;
const webRootDir = dirname(fileURLToPath(import.meta.url));

function resolveInstalledPackageDir(fromDir: string, pkgName: string): string | null {
  let cur = resolve(fromDir);
  while (true) {
    const candidate = join(cur, 'node_modules', pkgName, 'package.json');
    if (existsSync(candidate)) {
      return dirname(realpathSync(candidate));
    }
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function collectWebThirdPartyNotices(rootDir: string): string {
  const visited = new Map<string, { name: string; version: string; license: string; text: string }>();

  const walk = (pkgDir: string, includeSelf: boolean) => {
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
      name?: string;
      version?: string;
      license?: string | { type?: string };
      dependencies?: Record<string, string>;
    };
    const name = pkg.name ?? '';
    const version = pkg.version ?? '0.0.0';
    const key = `${name}@${version}`;
    if (includeSelf && name && !name.startsWith('@pharos/') && !visited.has(key)) {
      const licenseLabel =
        typeof pkg.license === 'string'
          ? pkg.license
          : typeof pkg.license?.type === 'string'
            ? pkg.license.type
            : 'UNKNOWN';
      const licenseFile = [
        'LICENSE',
        'LICENSE.md',
        'LICENSE.txt',
        'LICENSE.MIT',
        'LICENSE-MIT',
        'license',
        'license.md',
        'license.txt',
      ]
        .map((f) => join(pkgDir, f))
        .find((p) => existsSync(p));
      const text = licenseFile ? readFileSync(licenseFile, 'utf8').trim() : `License: ${licenseLabel}`;
      visited.set(key, { name, version, license: licenseLabel, text });
    }
    for (const depName of Object.keys(pkg.dependencies ?? {})) {
      const depDir = resolveInstalledPackageDir(pkgDir, depName);
      if (depDir) walk(depDir, true);
    }
  };

  walk(realpathSync(rootDir), false);

  const entries = [...visited.values()].sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
  const sections = [
    'Pharos Web Bundle — Third-Party Software Licenses & Notices',
    '===========================================================',
    '',
    ...entries.flatMap((entry) => [
      `--------------------------------------------------------------------------------`,
      `${entry.name}@${entry.version} (${entry.license})`,
      `--------------------------------------------------------------------------------`,
      entry.text,
      '',
    ]),
  ];
  return `${sections.join('\n')}\n`;
}

function emitThirdPartyLicensesPlugin(): Plugin {
  return {
    name: 'pharos-third-party-licenses',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD-PARTY-LICENSES.txt',
        source: collectWebThirdPartyNotices(webRootDir),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), emitThirdPartyLicensesPlugin()],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    headers: {
      'X-Frame-Options': 'SAMEORIGIN',
    },
    proxy: {
      '/api': {
        target: serverTarget,
        changeOrigin: false,
      },
      '/auth': {
        target: serverTarget,
        changeOrigin: false,
      },
      '/reports': {
        target: serverTarget,
        changeOrigin: false,
      },
      '/mcp': {
        target: serverTarget,
        changeOrigin: false,
      },
    },
  },
});
