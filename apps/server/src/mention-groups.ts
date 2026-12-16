import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  UpdateMentionGroupsInputSchema,
  type MentionGroup,
  type UpdateMentionGroupsInput,
} from '@pharos/schema';
import { openRegularFileReadOnlyNoFollow } from './paths.js';

const FILE_NAME = 'mention-groups.json';
const MAX_MENTION_GROUPS_BYTES = 1_000_000;

function resolveCanonicalHome(homeDir: string): string {
  const dirStat = lstatSync(homeDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error('Refusing to access mention groups in non-directory or symlinked homeDir');
  }
  return realpathSync(homeDir);
}

function assertRegularTargetOrMissing(target: string): void {
  if (!existsSync(target)) return;
  const st = lstatSync(target);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing to access non-regular or symlinked mention groups file: ${FILE_NAME}`);
  }
}

function normalizeGroups(groups: readonly MentionGroup[]): MentionGroup[] {
  return groups.map((g) => {
    const seen = new Set<string>();
    const members: string[] = [];
    for (const raw of g.members) {
      const clean = raw.trim();
      const lower = clean.toLowerCase();
      if (!clean || seen.has(lower)) continue;
      seen.add(lower);
      members.push(clean);
    }
    return {
      handle: g.handle.trim().toLowerCase(),
      label: g.label.trim(),
      members,
    };
  });
}

export function readMentionGroups(homeDir: string): MentionGroup[] {
  let fd: number | null = null;
  try {
    const canonicalHome = resolveCanonicalHome(homeDir);
    const path = join(canonicalHome, FILE_NAME);
    const opened = openRegularFileReadOnlyNoFollow(path, canonicalHome);
    fd = opened.fd;
    if (opened.size > MAX_MENTION_GROUPS_BYTES) return [];
    const parsed = JSON.parse(readFileSync(fd, 'utf-8')) as unknown;
    const checked = UpdateMentionGroupsInputSchema.safeParse(parsed);
    if (!checked.success) return [];
    return normalizeGroups(checked.data.groups);
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
}

export function writeMentionGroups(
  homeDir: string,
  rawInput: UpdateMentionGroupsInput,
): MentionGroup[] {
  const parsed = UpdateMentionGroupsInputSchema.parse(rawInput);
  const groups = normalizeGroups(parsed.groups);
  const canonicalHome = resolveCanonicalHome(homeDir);
  const target = join(canonicalHome, FILE_NAME);
  assertRegularTargetOrMissing(target);
  const tmp = join(
    canonicalHome,
    `.${FILE_NAME}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const payload = `${JSON.stringify({ groups }, null, 2)}\n`;
  let fd: number | null = null;
  try {
    const noFollow = fsConstants.O_NOFOLLOW ?? 0;
    fd = openSync(
      tmp,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    writeFileSync(fd, payload, 'utf-8');
    closeSync(fd);
    fd = null;
    assertRegularTargetOrMissing(target);
    renameSync(tmp, target);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
  return groups;
}
