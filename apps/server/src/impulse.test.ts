import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractReportReferences, lintVisualReportHtml } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCliArgs } from './cli.js';
import {
  buildImpulseEmbedFragment,
  inspectLinkedImpulseSkills,
  loadImpulseEmbedBundle,
  mergeImpulseEmbedIntoReportHtml,
  resolveImpulseInstallation,
  runImpulseCli,
  syncImpulseSkill,
  wrapImpulseEmbedAsReport,
} from './impulse.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeImpulseRepo(root: string, version: string, skillBody?: string): void {
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'skills', 'impulse-pharos-video'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'impulse-video',
        version,
        type: 'module',
        bin: { impulse: './bin/impulse.mjs' },
      },
      null,
      2,
    ),
    'utf8',
  );
  writeFileSync(
    join(root, 'bin', 'impulse.mjs'),
    `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
console.log(JSON.stringify({ version: pkg.version, argv: process.argv.slice(2) }));
`,
    'utf8',
  );
  writeFileSync(
    join(root, 'skills', 'impulse-pharos-video', 'SKILL.md'),
    skillBody ?? `---\nname: impulse-pharos-video\ndescription: Impulse ${version}\n---\n# Impulse v${version}\n`,
    'utf8',
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Impulse version-following discovery, passthrough CLI, skill sync, and embed wrapper', () => {
  it('follows live Impulse version upgrades dynamically without hardcoded versions', () => {
    const workspace = makeTempDir('pharos-impulse-ws-');
    const fakePharosRoot = join(workspace, 'pharos');
    const fakeImpulseRoot = join(workspace, 'impulse');
    mkdirSync(fakePharosRoot, { recursive: true });
    createFakeImpulseRepo(fakeImpulseRoot, '1.3.0');

    // Sibling discovery finds ../impulse at v1.3.0
    const v13 = resolveImpulseInstallation({
      pharosRoot: fakePharosRoot,
      cwd: fakePharosRoot,
      env: {},
    });
    expect(v13.source).toBe('sibling');
    expect(v13.version).toBe('1.3.0');
    expect(v13.rootDir).toBe(fakeImpulseRoot);
    expect(v13.skillDir).toBe(join(fakeImpulseRoot, 'skills', 'impulse-pharos-video'));

    // When Impulse upgrades in place to v1.4.2, Pharos picks it up immediately with zero Pharos changes
    createFakeImpulseRepo(fakeImpulseRoot, '1.4.2');
    const v14 = resolveImpulseInstallation({
      pharosRoot: fakePharosRoot,
      cwd: fakePharosRoot,
      env: {},
    });
    expect(v14.version).toBe('1.4.2');

    // Transparent passthrough forwards arbitrary future subcommands and flags verbatim, preserving args after --
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = runImpulseCli(
      ['future-export', '--format', 'mp4', '--critic', 'agy', '--', '--impulse-dir', '/literal-arg'],
      {
        pharosRoot: fakePharosRoot,
        cwd: fakePharosRoot,
        env: {},
        capturePassthroughOutput: true,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      },
    );
    expect(exitCode).toBe(0);
    expect(err).toEqual([]);
    const parsedOut = JSON.parse(out.join('\n')) as { version: string; argv: string[] };
    expect(parsedOut).toEqual({
      version: '1.4.2',
      argv: ['future-export', '--format', 'mp4', '--critic', 'agy', '--', '--impulse-dir', '/literal-arg'],
    });

    // PHAROS_IMPULSE_DIR overrides sibling checkout, and missing local install falls back to npx
    const overrideRepo = makeTempDir('pharos-impulse-override-');
    createFakeImpulseRepo(overrideRepo, '2.0.0-alpha.1');
    const viaEnv = resolveImpulseInstallation({
      pharosRoot: fakePharosRoot,
      cwd: fakePharosRoot,
      env: { PHAROS_IMPULSE_DIR: overrideRepo },
    });
    expect(viaEnv.source).toBe('env');
    expect(viaEnv.version).toBe('2.0.0-alpha.1');

    const isolatedRoot = makeTempDir('pharos-no-impulse-');
    const npxFallback = resolveImpulseInstallation({
      pharosRoot: isolatedRoot,
      cwd: isolatedRoot,
      env: { PATH: '' },
    });
    expect(npxFallback.source).toBe('npx');
    expect(npxFallback.version).toBeNull();
    expect(npxFallback.prefixArgs.slice(-2)).toEqual(['--yes', 'impulse-video']);

    // Global npm prefix shim layout (<binDir>/impulse + <binDir>/node_modules/impulse-video) is discovered on PATH
    const shimPrefix = makeTempDir('pharos-npm-prefix-');
    writeFileSync(join(shimPrefix, 'impulse'), '#!/bin/sh\n', 'utf8');
    createFakeImpulseRepo(join(shimPrefix, 'node_modules', 'impulse-video'), '1.5.0');
    const viaShim = resolveImpulseInstallation({
      pharosRoot: isolatedRoot,
      cwd: isolatedRoot,
      env: { PATH: shimPrefix },
    });
    expect(viaShim.source).toBe('path');
    expect(viaShim.version).toBe('1.5.0');

    // Global Unix prefix (<prefix>/bin/impulse -> ../lib/node_modules/impulse-video/bin/impulse.mjs) preserves stable lib/node_modules path
    const unixPrefix = makeTempDir('pharos-unix-prefix-');
    const storePkg = join(unixPrefix, 'store', 'impulse-1.6.0');
    createFakeImpulseRepo(storePkg, '1.6.0');
    mkdirSync(join(unixPrefix, 'bin'), { recursive: true });
    mkdirSync(join(unixPrefix, 'lib', 'node_modules'), { recursive: true });
    const stableLibPkg = join(unixPrefix, 'lib', 'node_modules', 'impulse-video');
    symlinkSync(storePkg, stableLibPkg, 'dir');
    symlinkSync(join(stableLibPkg, 'bin', 'impulse.mjs'), join(unixPrefix, 'bin', 'impulse'));
    const viaUnixPath = resolveImpulseInstallation({
      pharosRoot: isolatedRoot,
      cwd: isolatedRoot,
      env: { PATH: join(unixPrefix, 'bin') },
    });
    expect(viaUnixPath.source).toBe('path');
    expect(viaUnixPath.version).toBe('1.6.0');
    expect(viaUnixPath.rootDir).toBe(stableLibPkg);
    expect(viaUnixPath.skillDir).toBe(join(stableLibPkg, 'skills', 'impulse-pharos-video'));

    // Symlinked custom binary on PATH pointing elsewhere must NOT be shadowed by an unrelated prefix lib/node_modules install
    const customTarget = makeTempDir('pharos-custom-path-target-');
    createFakeImpulseRepo(customTarget, '1.9.0');
    rmSync(join(unixPrefix, 'bin', 'impulse'), { force: true });
    symlinkSync(join(customTarget, 'bin', 'impulse.mjs'), join(unixPrefix, 'bin', 'impulse'));
    const viaCustomLink = resolveImpulseInstallation({
      pharosRoot: isolatedRoot,
      cwd: isolatedRoot,
      env: { PATH: join(unixPrefix, 'bin') },
    });
    expect(viaCustomLink.source).toBe('path');
    expect(viaCustomLink.version).toBe('1.9.0');
    expect(viaCustomLink.rootDir).toBe(customTarget);

    // Multi-hop symlink chain on PATH (bin/impulse -> midLink -> customTarget/bin/impulse.mjs) must also beat prefix lib/node_modules
    const hopDir = makeTempDir('pharos-path-hops-');
    const midLink = join(hopDir, 'impulse-hop');
    symlinkSync(join(customTarget, 'bin', 'impulse.mjs'), midLink);
    rmSync(join(unixPrefix, 'bin', 'impulse'), { force: true });
    symlinkSync(midLink, join(unixPrefix, 'bin', 'impulse'));
    const viaMultiHop = resolveImpulseInstallation({
      pharosRoot: isolatedRoot,
      cwd: isolatedRoot,
      env: { PATH: join(unixPrefix, 'bin') },
    });
    expect(viaMultiHop.source).toBe('path');
    expect(viaMultiHop.version).toBe('1.9.0');
    expect(viaMultiHop.rootDir).toBe(customTarget);

    // Symlinked wrapper script pointing into another prefix's bin/ discovers that prefix's lib/node_modules/impulse-video
    const remotePrefix = makeTempDir('pharos-remote-prefix-');
    mkdirSync(join(remotePrefix, 'bin'), { recursive: true });
    const remoteWrapper = join(remotePrefix, 'bin', 'impulse');
    writeFileSync(remoteWrapper, '#!/bin/sh\n', 'utf8');
    createFakeImpulseRepo(join(remotePrefix, 'lib', 'node_modules', 'impulse-video'), '1.8.0');
    rmSync(join(unixPrefix, 'bin', 'impulse'), { force: true });
    symlinkSync(remoteWrapper, join(unixPrefix, 'bin', 'impulse'));
    const viaSymlinkedWrapper = resolveImpulseInstallation({
      pharosRoot: isolatedRoot,
      cwd: isolatedRoot,
      env: { PATH: join(unixPrefix, 'bin') },
    });
    expect(viaSymlinkedWrapper.source).toBe('path');
    expect(viaSymlinkedWrapper.version).toBe('1.8.0');
  });

  it('follows symlinked package-manager upgrades without re-syncing and allows uninstall with stale PHAROS_IMPULSE_DIR', () => {
    const ws = makeTempDir('pharos-pkg-swap-');
    const fakeHome = makeTempDir('pharos-pkg-home-');
    mkdirSync(join(fakeHome, '.agents', 'skills'), { recursive: true });
    mkdirSync(join(ws, 'node_modules'), { recursive: true });

    const storeV13 = join(ws, 'store', 'impulse-1.3.0');
    const storeV14 = join(ws, 'store', 'impulse-1.4.0');
    createFakeImpulseRepo(storeV13, '1.3.0', '# Impulse v1.3.0 Store\n');
    createFakeImpulseRepo(storeV14, '1.4.0', '# Impulse v1.4.0 Store\n');

    const pkgLink = join(ws, 'node_modules', 'impulse-video');
    symlinkSync(storeV13, pkgLink, 'dir');

    const synced = syncImpulseSkill({
      cwd: ws,
      pharosRoot: ws,
      env: {},
      userHome: fakeHome,
      mode: 'link',
    });
    expect(synced.installation.source).toBe('node_modules');
    expect(synced.installation.version).toBe('1.3.0');
    const installedLink = join(fakeHome, '.agents', 'skills', 'impulse-pharos-video');
    expect(readFileSync(join(installedLink, 'SKILL.md'), 'utf8')).toContain('v1.3.0 Store');

    // Simulate pnpm/npm upgrading node_modules/impulse-video by replacing the symlink with v1.4.0
    rmSync(pkgLink, { force: true });
    symlinkSync(storeV14, pkgLink, 'dir');

    // Without re-running sync-skill, BOTH live resolution AND the existing agent skill link now read v1.4.0!
    const upgraded = resolveImpulseInstallation({ cwd: ws, pharosRoot: ws, env: {} });
    expect(upgraded.version).toBe('1.4.0');
    expect(readFileSync(join(installedLink, 'SKILL.md'), 'utf8')).toContain('v1.4.0 Store');

    // Copy mode dereferences symlinked skill sources and NEVER writes marker into upstream source dir
    const copyHome = makeTempDir('pharos-copy-home-');
    mkdirSync(join(copyHome, '.agents', 'skills'), { recursive: true });
    const symlinkedSkillRepo = makeTempDir('pharos-symlinked-skill-');
    const externalSkillSource = makeTempDir('pharos-ext-skill-src-');
    writeFileSync(join(externalSkillSource, 'SKILL.md'), '# External skill\n', 'utf8');
    mkdirSync(join(symlinkedSkillRepo, 'bin'), { recursive: true });
    mkdirSync(join(symlinkedSkillRepo, 'skills'), { recursive: true });
    writeFileSync(
      join(symlinkedSkillRepo, 'package.json'),
      JSON.stringify({ name: 'impulse-video', version: '1.3.0', bin: { impulse: './bin/impulse.mjs' } }),
      'utf8',
    );
    writeFileSync(join(symlinkedSkillRepo, 'bin', 'impulse.mjs'), '#!/usr/bin/env node\n', 'utf8');
    // Put real skill inside symlinkedSkillRepo (including an empty subdir) so manifest `dirs` is exercised
    const realSkillDir = join(symlinkedSkillRepo, 'skills', 'real-impulse-skill');
    mkdirSync(join(realSkillDir, 'empty-assets'), { recursive: true });
    writeFileSync(join(realSkillDir, 'SKILL.md'), '# Dereferenced Skill\n', 'utf8');
    writeFileSync(join(realSkillDir, 'EXTRA.md'), '# Extra tracked file\n', 'utf8');
    symlinkSync(realSkillDir, join(symlinkedSkillRepo, 'skills', 'impulse-pharos-video'), 'dir');

    syncImpulseSkill({
      impulseDir: symlinkedSkillRepo,
      userHome: copyHome,
      mode: 'copy',
    });
    const copiedTarget = join(copyHome, '.agents', 'skills', 'impulse-pharos-video');
    expect(lstatSync(copiedTarget).isSymbolicLink()).toBe(false);
    expect(lstatSync(copiedTarget).isDirectory()).toBe(true);
    expect(existsSync(join(copiedTarget, '.pharos-impulse-managed'))).toBe(true);
    expect(existsSync(join(copiedTarget, 'empty-assets'))).toBe(true);
    expect(existsSync(join(realSkillDir, '.pharos-impulse-managed'))).toBe(false);

    // Editing a manifest-tracked file marks the managed copy modified and preserves it
    const extraCopy = join(copiedTarget, 'EXTRA.md');
    writeFileSync(extraCopy, '# User customized edit\n', 'utf8');
    const preservedOnEdit = syncImpulseSkill({
      impulseDir: symlinkedSkillRepo,
      userHome: copyHome,
      uninstall: true,
    });
    expect(preservedOnEdit.actions.find((a) => a.path === copiedTarget)?.action).toBe('preserve');
    writeFileSync(extraCopy, '# Extra tracked file\n', 'utf8');

    // A partial/subset managed copy (e.g. missing EXTRA.md with zero user edits) repairs cleanly on sync
    rmSync(extraCopy, { force: true });
    const repairedSubset = syncImpulseSkill({
      impulseDir: symlinkedSkillRepo,
      userHome: copyHome,
      mode: 'copy',
    });
    expect(repairedSubset.actions.find((a) => a.path === copiedTarget)?.action).toBe('update');
    expect(existsSync(extraCopy)).toBe(true);

    // Adding a custom user file inside a managed copy prevents deletion on update AND uninstall
    const userNote = join(copiedTarget, 'USER-NOTES.md');
    writeFileSync(userNote, '# Do not delete my notes\n', 'utf8');
    const preservedOnUpdate = syncImpulseSkill({
      impulseDir: symlinkedSkillRepo,
      userHome: copyHome,
      mode: 'copy',
    });
    expect(preservedOnUpdate.actions.find((a) => a.path === copiedTarget)?.action).toBe('preserve');
    expect(existsSync(userNote)).toBe(true);

    const preservedOnUninstall = syncImpulseSkill({
      impulseDir: symlinkedSkillRepo,
      userHome: copyHome,
      uninstall: true,
    });
    expect(preservedOnUninstall.actions.find((a) => a.path === copiedTarget)?.action).toBe('preserve');
    expect(existsSync(userNote)).toBe(true);

    // Once user-added file is removed, clean managed copy uninstalls cleanly
    rmSync(userNote, { force: true });
    const removedCleanCopy = syncImpulseSkill({
      impulseDir: symlinkedSkillRepo,
      userHome: copyHome,
      uninstall: true,
    });
    expect(removedCleanCopy.actions.find((a) => a.path === copiedTarget)?.action).toBe('remove');
    expect(existsSync(copiedTarget)).toBe(false);

    // Even if Impulse is deleted and PHAROS_IMPULSE_DIR points to a dead path, --uninstall still cleans up cleanly
    rmSync(pkgLink, { force: true });
    const cleaned = syncImpulseSkill({
      env: { PHAROS_IMPULSE_DIR: join(ws, 'deleted-impulse') },
      cwd: ws,
      pharosRoot: ws,
      userHome: fakeHome,
      uninstall: true,
    });
    expect(cleaned.actions.find((a) => a.path === installedLink)?.action).toBe('remove');
    expect(existsSync(installedLink)).toBe(false);
  });

  it('live-links impulse-pharos-video skill so edits in Impulse appear instantly, preserves unmanaged dirs, and uninstalls cleanly', () => {
    const fakeHome = makeTempDir('pharos-imp-home-');
    const impulseRepo = makeTempDir('pharos-imp-repo-');
    mkdirSync(join(fakeHome, '.agents', 'skills'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude', 'skills'), { recursive: true });
    createFakeImpulseRepo(impulseRepo, '1.3.0', '# Impulse v1.3.0 Live Skill\n');

    const first = syncImpulseSkill({
      impulseDir: impulseRepo,
      userHome: fakeHome,
      mode: 'link',
    });
    expect(first.installation.version).toBe('1.3.0');
    expect(first.actions).toHaveLength(2);
    expect(first.actions.every((a) => a.action === 'link')).toBe(true);

    const sharedLink = join(fakeHome, '.agents', 'skills', 'impulse-pharos-video');
    const claudeLink = join(fakeHome, '.claude', 'skills', 'impulse-pharos-video');
    expect(lstatSync(sharedLink).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(sharedLink, 'SKILL.md'), 'utf8')).toContain('Impulse v1.3.0');

    // Impulse updates its SKILL.md to v1.4.0 -> agents immediately read v1.4.0 through the live symlink!
    writeFileSync(
      join(impulseRepo, 'skills', 'impulse-pharos-video', 'SKILL.md'),
      '# Impulse v1.4.0 Live Skill\n',
      'utf8',
    );
    expect(readFileSync(join(sharedLink, 'SKILL.md'), 'utf8')).toContain('Impulse v1.4.0');
    expect(readFileSync(join(claudeLink, 'SKILL.md'), 'utf8')).toContain('Impulse v1.4.0');

    const inspected = inspectLinkedImpulseSkills(fakeHome, first.installation.skillDir);
    expect(inspected.every((s) => s.state === 'live-link')).toBe(true);

    // Re-running sync is idempotent (preserve)
    const second = syncImpulseSkill({
      impulseDir: impulseRepo,
      userHome: fakeHome,
      mode: 'link',
    });
    expect(second.actions.every((a) => a.action === 'preserve')).toBe(true);

    // Uninstall removes only managed symlinks and leaves Impulse repo intact
    const removed = syncImpulseSkill({
      impulseDir: impulseRepo,
      userHome: fakeHome,
      uninstall: true,
    });
    expect(removed.actions.every((a) => a.action === 'remove')).toBe(true);
    expect(existsSync(sharedLink)).toBe(false);
    expect(existsSync(claudeLink)).toBe(false);
    expect(existsSync(join(impulseRepo, 'skills', 'impulse-pharos-video', 'SKILL.md'))).toBe(true);

    // Unmanaged directory & custom symlinks (even ones ending in /impulse-pharos-video outside Impulse) are NEVER clobbered
    const customDir = join(fakeHome, '.claude', 'skills', 'impulse-pharos-video');
    mkdirSync(customDir, { recursive: true });
    writeFileSync(join(customDir, 'SKILL.md'), '# My custom user skill\n', 'utf8');
    const unrelatedBase = makeTempDir('unrelated-skill-');
    const customNamedSkill = join(unrelatedBase, 'skills', 'impulse-pharos-video');
    mkdirSync(customNamedSkill, { recursive: true });
    writeFileSync(join(customNamedSkill, 'SKILL.md'), '# Custom fork\n', 'utf8');
    symlinkSync(customNamedSkill, sharedLink, 'dir');

    const preserved = syncImpulseSkill({
      impulseDir: impulseRepo,
      userHome: fakeHome,
      mode: 'link',
    });
    expect(preserved.actions.every((a) => a.action === 'preserve')).toBe(true);
    expect(readFileSync(join(customDir, 'SKILL.md'), 'utf8')).toContain('My custom user skill');
    expect(lstatSync(sharedLink).isSymbolicLink()).toBe(true);

    // Unrelated package (non-impulse-video name) with matching skills/impulse-pharos-video path is ALSO preserved
    const otherPkg = makeTempDir('other-cli-pkg-');
    mkdirSync(join(otherPkg, 'bin'), { recursive: true });
    mkdirSync(join(otherPkg, 'skills', 'impulse-pharos-video'), { recursive: true });
    writeFileSync(
      join(otherPkg, 'package.json'),
      JSON.stringify({ name: 'other-video-cli', version: '1.0.0', bin: { other: './bin/cli.mjs' } }),
      'utf8',
    );
    writeFileSync(join(otherPkg, 'bin', 'cli.mjs'), '#!/usr/bin/env node\n', 'utf8');
    writeFileSync(join(otherPkg, 'skills', 'impulse-pharos-video', 'SKILL.md'), '# Other CLI\n', 'utf8');
    rmSync(sharedLink, { force: true });
    symlinkSync(join(otherPkg, 'skills', 'impulse-pharos-video'), sharedLink, 'dir');

    const preservedOtherPkg = syncImpulseSkill({
      impulseDir: impulseRepo,
      userHome: fakeHome,
      uninstall: true,
    });
    expect(preservedOtherPkg.actions.find((a) => a.path === sharedLink)?.action).toBe('preserve');
    expect(lstatSync(sharedLink).isSymbolicLink()).toBe(true);

    // Explicit --impulse-dir pointing to a custom-named fork STILL manages & uninstalls its own symlinks cleanly
    const explicitUninstall = syncImpulseSkill({
      impulseDir: otherPkg,
      userHome: fakeHome,
      uninstall: true,
    });
    expect(explicitUninstall.actions.find((a) => a.path === sharedLink)?.action).toBe('remove');
    expect(existsSync(sharedLink)).toBe(false);
  });

  it('wraps pharos_embed.json with patched audio/asset/poster URLs that pass 0-warning lint and auto-link extraction', () => {
    const outDir = makeTempDir('pharos-imp-embed-');
    const sampleBundle = {
      mountId: 'imp',
      css: '.imp-wrap{margin:12px 0}.imp-frame{aspect-ratio:16/9}',
      markup:
        '<div class="imp-wrap" id="imp_wrap"><button type="button" data-imp-vp="desktop">Desktop 16:9</button><div id="imp_stage"></div><audio id="imp_audio"></audio></div>',
      script:
        '(function(){ const DATA = {"audioSrc":"./narration.mp3","assets":{"hero_ui":"./shot.png"},"durationSec":42,"scenes":[{"s":0,"e":42}]}; console.log(DATA.audioSrc); })();',
    };
    writeFileSync(join(outDir, 'pharos_embed.json'), JSON.stringify(sampleBundle), 'utf8');

    const loaded = loadImpulseEmbedBundle(outDir);
    const fragment = buildImpulseEmbedFragment(loaded, {
      sectionTitle: 'Interactive Walkthrough',
      posterFileId: 'file_imp_poster',
      audioFileId: 'file_imp_audio',
      assetFileIds: { hero_ui: 'file_imp_hero' },
    });
    expect(fragment.sectionHtml).toContain('data-pharos-impulse="1"');
    expect(fragment.sectionHtml).toContain('data-pharos-poster="/api/files/file_imp_poster/content"');
    expect(fragment.script).toContain('"audioSrc":"/api/files/file_imp_audio/content"');
    expect(fragment.script).toContain('"hero_ui":"/api/files/file_imp_hero/content"');

    const reportHtml = wrapImpulseEmbedAsReport(loaded, {
      title: 'PagedAttention Architecture Walkthrough',
      lead: 'A 42-second Impulse walkthrough explaining paged KV cache allocation.',
      posterFileId: 'file_imp_poster',
      audioFileId: 'file_imp_audio',
      assetFileIds: { hero_ui: 'file_imp_hero' },
    });

    const refs = extractReportReferences(reportHtml);
    expect(refs.fileIds).toEqual(['file_imp_poster', 'file_imp_audio', 'file_imp_hero']);

    const lint = lintVisualReportHtml(reportHtml, {
      takeaway: 'Paged KV cache blocks eliminate 60-80% memory waste across concurrent requests.',
      sourceFileIds: refs.fileIds,
    });
    expect(lint.metrics.hasMedia).toBe(true);
    expect(lint.metrics.hasSourceLinks).toBe(true);
    expect(lint.warnings).toEqual([]);

    // Regex literal after closing block, commented-out const DATA, AND postfix division inside template interpolation (`${index++ / 10}`)
    const commentedBundle = {
      ...sampleBundle,
      script: `const R = /'/g;\nif (R) {} /'/.test("x");\nconst SP = [...typeof /'/];\n// const DATA = {};\n/* const DATA = {"audioSrc":"./decoy.mp3"}; */\nconst T = \`\${stats.in++ / 10}\`; const DATA = {"audioSrc":"./orig.mp3","assets":{"hero_ui":"./orig.png"}};`,
    };
    const patchedCommented = buildImpulseEmbedFragment(commentedBundle, {
      audioFileId: 'file_imp_audio',
      assetFileIds: { hero_ui: 'file_imp_hero' },
    });
    expect(patchedCommented.script).toContain('// const DATA = {};');
    expect(patchedCommented.script).toContain('"audioSrc":"/api/files/file_imp_audio/content"');
    expect(patchedCommented.script).toContain('"hero_ui":"/api/files/file_imp_hero/content"');

    // Audio-only fallback ignores commented-out AND string-embedded "audioSrc" examples, rewriting only active config
    expect(() =>
      buildImpulseEmbedFragment(
        { css: '.x{}', markup: '<div></div>', script: '// {"audioSrc":"./old.mp3"}\nconst doc = \'{"audioSrc":"./example.mp3"}\';\nconsole.log(doc);' },
        { audioFileId: 'file_imp_audio' },
      ),
    ).toThrow(/Unable to rewrite --audio-file-id/i);

    const patchedFallback = buildImpulseEmbedFragment(
      {
        css: '.x{}',
        markup: '<div></div>',
        script:
          'const doc = `outer ${`inner`} {"audioSrc":"./nested-example.mp3"}`; const doc2 = \'{"audioSrc":"./example.mp3"}\'; const cfg = {"audioSrc":"./live.mp3"};',
      },
      { audioFileId: 'file_imp_audio' },
    );
    expect(patchedFallback.script).toContain('{"audioSrc":"./nested-example.mp3"}');
    expect(patchedFallback.script).toContain('const doc2 = \'{"audioSrc":"./example.mp3"}\';');
    expect(patchedFallback.script).toContain('const cfg = {"audioSrc":"/api/files/file_imp_audio/content"};');

    // Empty audioFileId / posterFileId and invalid assetFileIds fail loudly instead of bypassing validation
    expect(() =>
      buildImpulseEmbedFragment(loaded, { audioFileId: '' }),
    ).toThrow(/Invalid audioFileId/i);

    expect(() =>
      buildImpulseEmbedFragment(loaded, { posterFileId: '' }),
    ).toThrow(/Invalid posterFileId/i);

    expect(() =>
      buildImpulseEmbedFragment(loaded, {
        audioFileId: 'file_imp_audio',
        assetFileIds: { hero_ui: '../bad/id!' },
      }),
    ).toThrow(/Invalid assetFileIds\.hero_ui/i);

    expect(() =>
      buildImpulseEmbedFragment(
        { css: '.x{}', markup: '<div></div>', script: 'console.log("new engine shape");' },
        { assetFileIds: { hero_ui: 'file_imp_hero' } },
      ),
    ).toThrow(/Unable to rewrite --asset-file-id/i);

    expect(() =>
      buildImpulseEmbedFragment(
        { css: '.x{}', markup: '<div></div>', script: 'console.log("no audio field");' },
        { audioFileId: 'file_imp_audio' },
      ),
    ).toThrow(/Unable to rewrite --audio-file-id/i);

    // CLI parser forwards arbitrary Impulse flags without rejecting unknown options
    expect(
      parseCliArgs(['impulse', 'build', '--input', 'topic.json', '--critic', 'agy', '--future-flag']),
    ).toEqual({
      command: 'impulse',
      args: ['build', '--input', 'topic.json', '--critic', 'agy', '--future-flag'],
    });
  });

  it('normalizes Impulse v1.4 spaced-capitals vbadge CSS so wrapped embeds pass report linter with zero warnings', () => {
    const v14Payload = {
      mountId: 'impv14dm',
      css: [
        '.impv14dm-wrap { margin: 14px 0; }',
        '.impv14dm-vbadge { font-size: 0.72rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 8px; }',
        '.impv14dm-vbadge.hot, .impv14dm-kcap.doom { text-transform: uppercase; letter-spacing: 0.02em; }',
      ].join('\n'),
      markup:
        '<div id="impv14dm_wrap" class="impv14dm-wrap"><div class="impv14dm-tb"><span class="impv14dm-vbadge">Vibe: doomscroll</span></div><div id="impv14dm_frame" class="impv14dm-frame desktop"><div id="impv14dm_stage"></div></div></div>',
      script: 'const DATA = {"audioSrc":"./narration.mp3","assets":{}};',
    };
    const wrapped = buildImpulseEmbedFragment(v14Payload, {
      audioFileId: 'file_v14_audio',
      posterFileId: 'file_v14_poster',
      sectionTitle: 'Interactive Explainer',
    });
    expect(wrapped.css).not.toMatch(/letter-spacing\s*:\s*0\.06em/i);
    expect(wrapped.css).toContain('letter-spacing:0');
    expect(wrapped.css).toContain('text-transform:none');
    // Grouped non-badge caption selector (.impv14dm-kcap.doom) keeps its own uppercase styling intact!
    expect(wrapped.css).toMatch(/\.impv14dm-kcap\.doom\s*\{[^}]*text-transform:\s*uppercase/i);

    const fullReport = wrapImpulseEmbedAsReport(v14Payload, {
      title: 'KV-Cache memory wall explained in 72 seconds',
      lead: 'Attention cache growth saturates GPU memory long before compute peaks.',
      audioFileId: 'file_v14_audio',
      posterFileId: 'file_v14_poster',
      sectionTitle: 'Interactive Explainer',
    });
    const lint = lintVisualReportHtml(fullReport, {
      takeaway: 'KV-cache memory growth saturates GPU capacity before compute bottlenecks appear.',
      sourceFileIds: ['file_v14_audio', 'file_v14_poster'],
    });
    expect(lint.warnings).toEqual([]);
  });

  it('supports Impulse v1.5 desktop & mobile cover thumbnails in embed CLI, fragment attrs, and signed sandboxed report delivery', async () => {
    const outDir = makeTempDir('pharos-impulse-v15-');
    // Two distinct valid minimal 1x1 JPEG fixtures (red vs blue pixel)
    const validDeskJpeg = Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
      'base64',
    );
    const validMobJpeg = Buffer.from(
      '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
      'base64',
    );
    writeFileSync(
      join(outDir, 'pharos_embed.json'),
      JSON.stringify({
        mountId: 'impv15',
        css: '.impv15-wrap { margin: 12px 0; }',
        markup:
          '<div id="impv15_wrap" class="impv15-wrap"><div id="impv15_frame" class="impv15-frame desktop"><div id="impv15_stage"></div></div><div class="impv15-ctrl"><button id="impv15_play">Play</button><input id="impv15_scrub" type="range" min="0" max="10" value="0" /></div></div>',
        script: 'const DATA = {"audioSrc":"./narration.mp3","assets":{}};',
      }),
      'utf8',
    );
    writeFileSync(join(outDir, 'thumbnail_16x9.jpg'), validDeskJpeg);
    writeFileSync(join(outDir, 'thumbnail_9x16.jpg'), validMobJpeg);

    // Missing subdirectory never falls back to searching parent directory
    const { detectImpulseThumbnails } = await import('./impulse.js');
    expect(detectImpulseThumbnails(join(outDir, 'does-not-exist'))).toEqual({
      desktop16x9: null,
      mobile9x16: null,
    });

    // CLI fragment output detects both v1.5 thumbnails and emits both poster attributes
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = runImpulseCli(
      [
        'embed',
        '--dir',
        outDir,
        '--poster-file-id',
        'file_v15_desk',
        '--poster-mobile-file-id',
        'file_v15_mob',
        '--audio-file-id',
        'file_v15_audio',
      ],
      {
        stdout: (l) => stdout.push(l),
        stderr: (l) => stderr.push(l),
      },
    );
    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    const frag = JSON.parse(stdout.join('\n')) as {
      sectionHtml: string;
      detectedThumbnails?: { desktop16x9: string | null; mobile9x16: string | null };
    };
    expect(frag.sectionHtml).toContain('data-pharos-poster="/api/files/file_v15_desk/content"');
    expect(frag.sectionHtml).toContain('data-pharos-poster-mobile="/api/files/file_v15_mob/content"');
    expect(frag.detectedThumbnails).toEqual({
      desktop16x9: join(outDir, 'thumbnail_16x9.jpg'),
      mobile9x16: join(outDir, 'thumbnail_9x16.jpg'),
    });

    // Rejects invalid posterMobileFileId
    expect(() =>
      buildImpulseEmbedFragment(
        { css: '.x{}', markup: '<div></div>', script: 'const DATA = {"audioSrc":"a.mp3"};' },
        { posterMobileFileId: '../bad' },
      ),
    ).toThrow(/Invalid posterMobileFileId/i);

    // Sandboxed /reports/:docId signs BOTH desktop and mobile poster URLs with ?mt= grants
    const { PharosStore } = await import('./db.js');
    const { createPharosHttpServer } = await import('./http.js');
    const home = makeTempDir('pharos-impulse-v15-srv-');
    const store = new PharosStore(home);
    const token = 'pharos_v15_thumb_token';
    const handle = createPharosHttpServer({ store, authToken: token });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const { project } = store.upsertProgress({
        project: { id: 'prj_v15', name: 'Thumb Lab', summary: 'v1.5 cover check' },
      });
      const deskFile = store.attachFile({
        projectId: project.id,
        name: 'thumbnail_16x9.jpg',
        folder: 'Briefs',
        fileType: 'image',
        mimeType: 'image/jpeg',
        summary: '16:9 cover',
        contentBase64: validDeskJpeg.toString('base64'),
      });
      const mobFile = store.attachFile({
        projectId: project.id,
        name: 'thumbnail_9x16.jpg',
        folder: 'Briefs',
        fileType: 'image',
        mimeType: 'image/jpeg',
        summary: '9:16 cover',
        contentBase64: validMobJpeg.toString('base64'),
      });
      const reportHtml = wrapImpulseEmbedAsReport(
        {
          css: '.impv15-wrap { margin: 12px 0; }',
          markup:
            '<div id="impv15_wrap" class="impv15-wrap"><div id="impv15_frame" class="impv15-frame desktop"><div id="impv15_stage"></div></div><div class="impv15-ctrl"><button id="impv15_play">Play</button><input id="impv15_scrub" type="range" min="0" max="10" value="0" /></div></div>',
          script: 'const DATA = {"audioSrc":"","assets":{}};',
        },
        {
          title: 'Impulse v1.5 Cover Report',
          posterFileId: deskFile.id,
          posterMobileFileId: mobFile.id,
        },
      );
      const { document: published } = store.publishDocument({
        projectId: project.id,
        folder: 'Briefs',
        title: 'Impulse v1.5 Cover Report',
        summary: 'Tests desktop & mobile thumbnail signing',
        takeaway: 'Both 16:9 and 9:16 thumbnails load cleanly inside sandboxed report iframes.',
        html: reportHtml,
      });
      // Both thumbnail files are auto-linked into sourceFileIds
      expect(published.sourceFileIds).toEqual(expect.arrayContaining([deskFile.id, mobFile.id]));

      const res = await fetch(`${url}/reports/${published.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      const html = await res.text();
      const deskMatch = html.match(
        new RegExp(`data-pharos-poster="(/api/files/${deskFile.id}/content\\?mt=[^"]+)"`),
      );
      const mobMatch = html.match(
        new RegExp(`data-pharos-poster-mobile="(/api/files/${mobFile.id}/content\\?mt=[^"]+)"`),
      );
      expect(deskMatch).toBeTruthy();
      expect(mobMatch).toBeTruthy();

      // Signed URLs fetch cleanly WITHOUT Bearer header and return exact distinct JPEG payloads
      const fetchDesk = await fetch(`${url}${deskMatch![1]}`);
      const fetchMob = await fetch(`${url}${mobMatch![1]}`);
      expect(fetchDesk.status).toBe(200);
      expect(fetchMob.status).toBe(200);
      expect(fetchDesk.headers.get('content-type')).toContain('image/jpeg');
      expect(fetchMob.headers.get('content-type')).toContain('image/jpeg');
      expect(Buffer.from(await fetchDesk.arrayBuffer())).toEqual(validDeskJpeg);
      expect(Buffer.from(await fetchMob.arrayBuffer())).toEqual(validMobJpeg);
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('merges Impulse embeds into existing report templates via --into with deterministic re-runs, compact JSON output, and collision checks', () => {
    const dir = makeTempDir('pharos-impulse-into-');
    const bundleV1 = {
      mountId: 'imp',
      css: '.imp-wrap { margin: 12px 0; }',
      markup: '<div id="imp_wrap" class="imp-wrap"><div id="imp_stage">v1 stage</div></div>',
      script:
        '(function(){ const DATA = {"audioSrc":"./narration.mp3","price":"$100 $& $1"}; console.log(DATA.price); })();',
    };
    const bundleV2 = {
      mountId: 'imp',
      css: '.imp-wrap { margin: 16px 0; }',
      markup: '<div id="imp_wrap" class="imp-wrap"><div id="imp_stage">v2 stage</div></div>',
      script:
        '(function(){ const DATA = {"audioSrc":"./narration.mp3","price":"$200 $&"}; console.log(DATA.price); })();',
    };
    writeFileSync(join(dir, 'pharos_embed.json'), JSON.stringify(bundleV1), 'utf8');

    // 1. Explicit markers merge + `$` characters preserved verbatim
    const templateWithMarkers = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Architecture Brief</title>
  <style>
    body { margin: 0; }
    <!-- pharos:impulse-styles -->
  </style>
</head>
<body>
<main class="page pharos-editorial">
  <h1>Architecture Brief</h1>
  <p class="lead">Concise verdict.</p>
  <div class="kpis"><div class="kpi"><span class="val">3</span><span class="lab">Steps</span></div></div>
  <!-- pharos:impulse walkthrough -->
  <section class="sec" data-section="Details"><h2>Details</h2><p>Body text.</p></section>
</main>
<!-- pharos:impulse-scripts -->
</body>
</html>`;
    const templatePath = join(dir, 'report.template.html');
    const outPath = join(dir, 'report.html');
    writeFileSync(templatePath, templateWithMarkers, 'utf8');

    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const code = runImpulseCli(
      [
        'embed',
        '--dir',
        dir,
        '--into',
        templatePath,
        '--out',
        outPath,
        '--audio-file-id',
        'file_narration_1',
        '--poster-file-id',
        'file_poster_1',
      ],
      {
        cwd: dir,
        stdout: (line) => stdoutLines.push(line),
        stderr: (line) => stderrLines.push(line),
      },
    );
    expect(code).toBe(0);
    expect(stderrLines).toEqual([]);
    const meta1 = JSON.parse(stdoutLines.join('\n')) as {
      outPath: string;
      byteLength: number;
      sha256: string;
      slot: string;
      mountId: string;
      impulseHash: string;
      valid: boolean;
    };
    expect(meta1.valid).toBe(true);
    expect(meta1.slot).toBe('walkthrough');
    expect(meta1.mountId).toBe('imp');
    expect(meta1.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(meta1.impulseHash).toMatch(/^[a-f0-9]{16}$/);
    expect(stdoutLines.join('\n')).not.toContain('v1 stage');

    const merged1 = readFileSync(outPath, 'utf8');
    expect(Buffer.byteLength(merged1, 'utf8')).toBe(meta1.byteLength);
    expect(merged1).toContain(`data-pharos-impulse-hash="${meta1.impulseHash}"`);
    expect(merged1).toContain('/api/files/file_narration_1/content');
    expect(merged1).toContain('"$100 $& $1"');
    expect(readFileSync(templatePath, 'utf8')).toBe(templateWithMarkers);

    // 2. Deterministic re-run on already-merged output replaces cleanly without duplicating styles/scripts
    const merged2 = mergeImpulseEmbedIntoReportHtml(merged1, bundleV2, {
      audioFileId: 'file_narration_2',
      posterFileId: 'file_poster_2',
    });
    expect(merged2.impulseHash).not.toBe(meta1.impulseHash);
    expect(merged2.html).toContain('v2 stage');
    expect(merged2.html).not.toContain('v1 stage');
    expect((merged2.html.match(/pharos:impulse:start:walkthrough/g) ?? []).length).toBe(1);
    expect((merged2.html.match(/pharos:impulse-scripts:start:walkthrough/g) ?? []).length).toBe(1);

    // 3. Default fallback (no explicit markers) inserts right below .kpis
    const plainTemplate = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>body{color:var(--ink)}</style></head><body><main class="page pharos-editorial"><h1>Plain</h1><p class="lead">Lead.</p><div class="kpis"><div class="kpi"><span class="val">1</span></div></div><section class="sec" data-section="Next"><h2>Next</h2><p>Keep.</p></section></main></body></html>`;
    const fallbackMerged = mergeImpulseEmbedIntoReportHtml(plainTemplate, bundleV1, {
      audioFileId: 'file_audio_fb',
    });
    expect(fallbackMerged.html.indexOf('class="kpis"')).toBeLessThan(
      fallbackMerged.html.indexOf('data-pharos-impulse="1"'),
    );
    expect(fallbackMerged.html.indexOf('data-pharos-impulse="1"')).toBeLessThan(
      fallbackMerged.html.indexOf('data-section="Next"'),
    );

    // 4. Reject duplicate mountId across different slots
    const multiSlotTemplate = `<!doctype html><html><head></head><body><main class="page pharos-editorial"><h1>Multi</h1><!-- pharos:impulse one --><!-- pharos:impulse two --></main></body></html>`;
    const firstSlot = mergeImpulseEmbedIntoReportHtml(multiSlotTemplate, bundleV1, {
      slot: 'one',
      explicitSlot: true,
    });
    expect(() =>
      mergeImpulseEmbedIntoReportHtml(firstSlot.html, bundleV2, {
        slot: 'two',
        explicitSlot: true,
      }),
    ).toThrow(/Duplicate Impulse player mount ID "imp"/);

    // Different mountId succeeds in second slot
    const distinctBundle = {
      mountId: 'imp2',
      css: '.imp2-wrap { margin: 8px 0; }',
      markup: '<div id="imp2_wrap"><div id="imp2_stage">second</div></div>',
      script: '(function(){ const DATA = {"audioSrc":"./a2.mp3"}; })();',
    };
    const bothSlots = mergeImpulseEmbedIntoReportHtml(firstSlot.html, distinctBundle, {
      slot: 'two',
      explicitSlot: true,
    });
    expect(bothSlots.html).toContain('id="imp_wrap"');
    expect(bothSlots.html).toContain('id="imp2_wrap"');

    // 5. Reject forbidden HTML inside template during local merge validation
    const unsafeTemplate = `<main><h1>Bad</h1><iframe src="https://evil.example"></iframe></main>`;
    expect(() => mergeImpulseEmbedIntoReportHtml(unsafeTemplate, bundleV1)).toThrow(
      /failed HTML validation/i,
    );

    // 6. CLI rejects --into without --out or combined with --title
    expect(() =>
      runImpulseCli(['embed', '--dir', dir, '--into', templatePath], {
        cwd: dir,
        stdout: () => {},
        stderr: () => {},
      }),
    ).toThrow(/Missing --out/);
    expect(() =>
      runImpulseCli(['embed', '--dir', dir, '--into', templatePath, '--out', outPath, '--title', 'X'], {
        cwd: dir,
        stdout: () => {},
        stderr: () => {},
      }),
    ).toThrow(/Cannot combine --into with --title/);
  });

  it('handles context-aware merging safely for script strings, print styles, <section class="kpis">, long mount IDs, heading-only reports, and exact raw-byte limits', async () => {
    const { computeReportRevisionDiff, extractReportSectionTitles } = await import('@pharos/schema');
    const bundleA = {
      mountId: 'imp',
      css: '.imp-wrap { margin: 12px 0; }',
      markup: '<div id="imp_wrap"><div id="imp_stage">stage-a</div></div>',
      script: '(function(){ const DATA = {"audioSrc":"./a.mp3"}; })();',
    };
    const bundleB = {
      mountId: 'imp',
      css: '.imp-wrap { margin: 20px 0; }',
      markup: '<div id="imp_wrap"><div id="imp_stage">stage-b</div></div>',
      script: '(function(){ const DATA = {"audioSrc":"./b.mp3"}; })();',
    };

    // 1. Fake managed start marker inside a <script> string must NOT eat intervening HTML on re-merge
    const templateWithScriptDoc = `<!doctype html><html><head><title>Doc</title></head><body>
<script>const docExample = "<!-- pharos:impulse:start:walkthrough -->";</script>
<main class="page pharos-editorial">
  <h1>Keep Everything</h1>
  <p class="lead">Important intro that must survive re-merge.</p>
  <section class="sec" data-section="Critical Findings"><h2>Critical Findings</h2><p>Keep me intact.</p></section>
  <!-- pharos:impulse walkthrough -->
</main>
<!-- pharos:impulse-scripts -->
</body></html>`;
    const pass1 = mergeImpulseEmbedIntoReportHtml(templateWithScriptDoc, bundleA);
    const pass2 = mergeImpulseEmbedIntoReportHtml(pass1.html, bundleB);
    expect(pass2.html).toContain('Important intro that must survive re-merge.');
    expect(pass2.html).toContain('Keep me intact.');
    expect(pass2.html).toContain('stage-b');
    expect(pass2.html).not.toContain('stage-a');

    // 2. Unmatched managed start/end markers are rejected
    expect(() =>
      mergeImpulseEmbedIntoReportHtml(
        '<main><!-- pharos:impulse:start:walkthrough --><p>Unclosed</p></main>',
        bundleA,
      ),
    ).toThrow(/unclosed managed section/i);
    expect(() =>
      mergeImpulseEmbedIntoReportHtml(
        '<main><!-- pharos:impulse:end:walkthrough --><p>Orphan</p></main>',
        bundleA,
      ),
    ).toThrow(/unmatched managed section/i);

    // 3. Explicit script placeholder inside an existing <script> is rejected cleanly
    expect(() =>
      mergeImpulseEmbedIntoReportHtml(
        '<html><body><main><h1>X</h1><!-- pharos:impulse walkthrough --></main><script>\n<!-- pharos:impulse-scripts -->\n</script></body></html>',
        bundleA,
      ),
    ).toThrow(/outside <script> tags/i);

    // 4. <section class="kpis"> and <style media="print"> are handled cleanly
    const printAndSectionKpis = `<!doctype html><html><head><style media="print">body{color:#000}</style></head><body>
<main class="page pharos-editorial">
  <h1>Quarterly Report</h1>
  <section class="kpis"><div class="kpi"><span class="val">99%</span></div></section>
  <section class="sec" data-section="Body"><h2>Body</h2><p>After KPIs.</p></section>
</main></body></html>`;
    const mergedPrint = mergeImpulseEmbedIntoReportHtml(printAndSectionKpis, bundleA);
    // Player CSS must live in its own non-print <style>, not inside <style media="print">
    expect(mergedPrint.html).toContain('<style media="print">body{color:#000}</style>');
    expect(mergedPrint.html.indexOf('class="kpis"')).toBeLessThan(
      mergedPrint.html.indexOf('data-pharos-impulse="1"'),
    );
    expect(mergedPrint.html.indexOf('data-pharos-impulse="1"')).toBeLessThan(
      mergedPrint.html.indexOf('data-section="Body"'),
    );

    // 5. Long mount IDs (> 41 chars) are preserved and still trigger duplicate-ID detection
    const longMountId = 'imp_very_long_batch_generated_walkthrough_identifier_over_forty_one_chars';
    const longBundle = {
      mountId: longMountId,
      css: '.long-wrap { margin: 8px 0; }',
      markup: `<div id="${longMountId}_wrap"><div id="${longMountId}_stage">long</div></div>`,
      script: '(function(){ const DATA = {"audioSrc":"./l.mp3"}; })();',
    };
    const twoSlotTpl =
      '<html><body><main><h1>Long ID</h1><!-- pharos:impulse s1 --><!-- pharos:impulse s2 --></main></body></html>';
    const slotOne = mergeImpulseEmbedIntoReportHtml(twoSlotTpl, longBundle, {
      slot: 's1',
      explicitSlot: true,
    });
    expect(slotOne.mountId).toBe(longMountId);
    expect(() =>
      mergeImpulseEmbedIntoReportHtml(slotOne.html, longBundle, {
        slot: 's2',
        explicitSlot: true,
      }),
    ).toThrow(/Duplicate Impulse player/i);

    // 6. Heading-only report (<h2> without data-section) keeps ALL existing headings in outline & diff
    const headingOnlyV1 = `<!doctype html><html><body><main class="page pharos-editorial">
  <h1>Heading Report</h1>
  <p class="lead">Uses h2 sections without data-section.</p>
  <h2>Market Context</h2>
  <p>Existing section one.</p>
  <h2>Pricing Model</h2>
  <p>Existing section two.</p>
</main></body></html>`;
    const headingMergedV1 = mergeImpulseEmbedIntoReportHtml(headingOnlyV1, bundleA);
    expect(headingMergedV1.html).not.toContain('data-section=');
    expect(extractReportSectionTitles(headingMergedV1.html)).toEqual([
      'Video Walkthrough',
      'Market Context',
      'Pricing Model',
    ]);
    const diffAdd = computeReportRevisionDiff(headingOnlyV1, headingMergedV1.html, {
      fromRevision: 1,
      toRevision: 2,
    });
    expect(diffAdd.removedSections).toEqual([]);
    expect(diffAdd.addedSections).toBe(1);
    expect(diffAdd.sections[0]!.title).toBe('Video Walkthrough');

    // Updating the walkthrough in a heading-only report still flags Video Walkthrough as modified
    const headingMergedV2 = mergeImpulseEmbedIntoReportHtml(headingMergedV1.html, bundleB);
    const diffUpd = computeReportRevisionDiff(headingMergedV1.html, headingMergedV2.html, {
      fromRevision: 2,
      toRevision: 3,
    });
    expect(diffUpd.modifiedSections).toBe(1);
    expect(diffUpd.sections[0]!.title).toBe('Video Walkthrough');
    expect(diffUpd.sections[0]!.preview).toBe('Interactive walkthrough updated');

    // 7. Exact raw UTF-8 byte boundary (1,500,000) is enforced even with surrounding whitespace
    const padSize = 1_500_000 - 120;
    const hugeTemplate = `${' '.repeat(500)}<main><h1>Big</h1><p>${'a'.repeat(padSize)}</p></main>`;
    expect(() => mergeImpulseEmbedIntoReportHtml(hugeTemplate, bundleA)).toThrow(
      /exceeding the 1,500,000-byte limit/i,
    );
  });
});
