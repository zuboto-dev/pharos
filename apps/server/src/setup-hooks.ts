/**
 * Unified 4-layer Pharos-first enforcement hook script generators shared across
 * Antigravity, Claude Code, and Codex CLI (`pharos setup`):
 *   1a. SessionStart orientation (workspace AGENTS.md project pin + Pharos-first reminder)
 *   1b. Turn-start project cue (Antigravity PreInvocation[0] / Claude & Codex UserPromptSubmit)
 *   2.  PreToolUse local-report hard-deny (blocks new report-shaped .md/.html/artifact writes & shell redirects)
 *   3.  PostToolUse backup nudge (Antigravity write_file compatibility net)
 *   4.  Stop delivery guard (catches unpublished deliverables, multi-section chat walls, and unposted decisions)
 *
 * Every generated script is zero-dependency ESM Node, reads bounded stdin, never follows symlinks,
 * makes zero network calls, reads zero secrets, respects explicit opt-outs, existing repo files,
 * docs/, scratch/, temp paths, slash commands (/learn, /code-review), and fails open on malformed
 * or oversized input.
 */

export type HookClientFormat = 'antigravity' | 'claude' | 'codex';

export const MANAGED_HOOK_MARKER = '// pharos-managed-hook';
export const PROJECT_BEGIN = '<!-- pharos:project:begin -->';
export const PROJECT_END = '<!-- pharos:project:end -->';
export const WORKSPACE_PROJECT_ID_PATTERN = '[A-Za-z0-9][A-Za-z0-9_-]{0,79}';

const SHARED_OPT_OUT_AND_INTENT_SRC = `const CHAT_ONLY_OPT_OUT_RE =
  /(?:\\bchat[-\\s]only\\b|(?:\\bstay|\\bkeep(?:\\s+(?:this|it))?|\\brun(?:\\s+(?:in|as))?|\\bin)\\s+read[-\\s]only\\b|\\bread[-\\s]only\\s+(?:code\\s+)?(?:mode|pass|session|check|audit|review|inspection|analysis|only)\\b|\\bno\\s+(?:file\\s+)?edits?\\b|\\bdo\\s+not\\s+(?:(?:run\\s+[^.\\n]{0,50},?\\s*(?:or\\s+)?|modify\\s+or\\s+))?(?:edit|write|modify)\\s+(?:any\\s+)?(?:files?|code|repo|disk|anything)\\b|\\breturn\\s*:?\\s*(?:\\n\\s*-\\s*)?(?:concrete\\s+)?findings\\b|\\bfinal\\s+verdict\\s*:\\s*approve\\b|(?<!\\bnot\\s)(?<!\\bdon['’]t\\s)(?<!\\bdo\\snot\\s)(?<!\\bnever\\s)(?<!\\binstead\\s+of\\s)(?<!\\brather\\s+than\\s)\\b(?:reply|answer|respond|keep(?:\\s+it)?|stay|leave(?:\\s+it)?)\\s+(?:only\\s+)?in\\s+chat\\b|(?<!\\bnot\\s)(?<!\\bnever\\s)\\bonly\\s+in\\s+chat\\b|\\b(?:don['’]t|do\\s+not)\\s+publish(?:\\s+(?:this|it|to\\s+pharos|a\\s+report|to\\s+the\\s+board))?(?!\\s+(?:the\\s+|a\\s+|to\\s+)?(?:npm|package|release|tag|crate|gem|pypi|docker|github|artifact))\\b|\\b(?:no|skip|without)\\s+pharos\\b|(?<!\\bnot\\s)(?<!\\bnot\\s+a\\s)(?<!\\bnot\\s+as\\s+a\\s)(?<!\\bdon['’]t\\s)(?<!\\bdo\\s+not\\s)(?<!\\bnever\\s)(?<!\\binstead\\s+of\\s)(?<!\\brather\\s+than\\s)(?<!\\binstead\\s+of\\s+a\\s)(?<!\\bfix\\s)(?<!\\bfixing\\s)(?<!\\bdebug\\s)(?<!\\btest\\s)(?<!\\bhandle\\s)\\b(?:save\\s+(?:it\\s+|this\\s+)?(?:as\\s+a\\s+)?local(?:ly|\\s+(?:markdown\\s+|html\\s+)?file)|write\\s+(?:it\\s+|this\\s+)?to\\s+(?:disk|a\\s+local\\s+file)|local\\s+(?:markdown\\s+|html\\s+)?file\\s+only|as\\s+a\\s+local\\s+(?:markdown\\s+|html\\s+)?file)\\b|\\bjust\\s+tell\\s+me\\b|\\bquick\\s+question\\b|\\byes\\s+or\\s+no\\b)/i;

const SLASH_COMMAND_RE =
  /^(?:\\/[a-z0-9_:-]+(?:\\s|$)|(?:<command-message>[\\s\\S]*?<\\/command-message>\\s*)?<command-name>\\s*\\/[a-z0-9_:-]+\\s*<\\/command-name>)/i;

const LEARN_COMMAND_RE =
  /^(?:\\/learn\\b|(?:<command-message>[\\s\\S]*?<\\/command-message>\\s*)?<command-name>\\s*\\/learn\\s*<\\/command-name>)/i;

const REPORT_INTENT_RE =
  /\\b(report|audit|review|research|analy[sz](?:e|is)|plan|roadmap|spec|blueprint|scorecard|summar(?:y|ize|ise)|brief|compar(?:e|ison)|evaluat(?:e|ion)|investigat(?:e|ion)|architecture)\\b/i;

function promptExplicitlyNamesFile(prompts, fileName) {
  if (!fileName || !Array.isArray(prompts) || prompts.length === 0) return false;
  const escaped = fileName.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
  const mentionRe = new RegExp(
    '(?<!\\\\bnot\\\\s)(?<!\\\\bnever\\\\s)(?<!\\\\bdon[\\'’]t\\\\s)(?<!\\\\bdo\\\\s+not\\\\s)(?:^|[\\\\s\\\\x60"\\'(/:\\\\\\\\])' +
      escaped +
      '(?=$|[\\\\s\\\\x60"\\'),;:!?]|\\\\.(?!\\\\w))',
    'i',
  );
  const negBeforeRe = new RegExp(
    '\\\\b(?:not|never|don[\\'’]t|do\\\\s+not|instead\\\\s+of|rather\\\\s+than)\\\\b[^.\\\\n]{0,40}' +
      escaped,
    'i',
  );
  for (const p of prompts) {
    if (typeof p !== 'string' || !p) continue;
    if (mentionRe.test(p) && !negBeforeRe.test(p)) return true;
  }
  return false;
}`;

const SHARED_WORKSPACE_ANCHOR_SRC = `const MAX_AGENTS_MD_BYTES = 32768;
const PROJECT_BEGIN = ${JSON.stringify(PROJECT_BEGIN)};
const PROJECT_END = ${JSON.stringify(PROJECT_END)};
const PROJECT_LINE_RE = new RegExp(
  '^\\\\s*-\\\\s*(?:\\\\*\\\\*Pharos Project ID:\\\\*\\\\*|Pharos Project ID:)\\\\s*(?:\`(${WORKSPACE_PROJECT_ID_PATTERN})\`|(${WORKSPACE_PROJECT_ID_PATTERN}))\\\\s*$',
);

function parseManagedProjectBlock(text) {
  const startIdx = text.indexOf(PROJECT_BEGIN);
  const firstEndIdx = text.indexOf(PROJECT_END);
  if (startIdx < 0 || firstEndIdx < 0 || firstEndIdx < startIdx) return null;
  if (text.indexOf(PROJECT_BEGIN, startIdx + PROJECT_BEGIN.length) >= 0) return null;
  if (text.indexOf(PROJECT_END, firstEndIdx + PROJECT_END.length) >= 0) return null;
  const block = text.slice(startIdx + PROJECT_BEGIN.length, firstEndIdx);
  let matchedId = null;
  for (const line of block.split(/\\r?\\n/)) {
    if (!line.includes('Pharos Project ID:')) continue;
    const match = line.match(PROJECT_LINE_RE);
    if (!match) return null;
    const id = match[1] || match[2];
    if (matchedId !== null) return null;
    matchedId = id;
  }
  return matchedId;
}

function hasSymlinkSegmentAboveBoundary(targetDir) {
  try {
    const resolvedTarget = resolve(targetDir);
    const stopSet = new Set([
      resolve(homedir()),
      resolve(tmpdir()),
      '/var',
      '/private/var',
      '/tmp',
      '/private/tmp',
    ]);
    let cur = resolvedTarget;
    for (let i = 0; i < 64; i += 1) {
      if (stopSet.has(cur)) break;
      const st = lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) return true;
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return false;
  } catch {
    return true;
  }
}

function isRepoRootDir(dir) {
  try {
    const gitPath = join(dir, '.git');
    lstatSync(gitPath);
    return true;
  } catch {
    return false;
  }
}

function readAnchorInDir(dir) {
  try {
    const dirStat = lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const agentsPath = join(dir, 'AGENTS.md');
    const st = lstatSync(agentsPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_AGENTS_MD_BYTES) return null;
    const noFollow = fsConstants.O_NOFOLLOW ?? 0;
    const fd = openSync(agentsPath, fsConstants.O_RDONLY | noFollow);
    try {
      const openSt = fstatSync(fd);
      if (!openSt.isFile() || openSt.size > MAX_AGENTS_MD_BYTES) return null;
      const buf = Buffer.alloc(MAX_AGENTS_MD_BYTES + 1);
      let offset = 0;
      while (offset < buf.length) {
        const n = readSync(fd, buf, offset, buf.length - offset, offset);
        if (n <= 0) break;
        offset += n;
      }
      if (offset > MAX_AGENTS_MD_BYTES) return null;
      return parseManagedProjectBlock(buf.subarray(0, offset).toString('utf8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function detectWorkspaceProjectId(candidateDir) {
  if (typeof candidateDir !== 'string' || !candidateDir || candidateDir.includes('\\0')) {
    return null;
  }
  try {
    let dir = resolve(candidateDir);
    if (hasSymlinkSegmentAboveBoundary(dir)) return null;
    const homeDir = resolve(homedir());
    for (let depth = 0; depth < 6; depth += 1) {
      const found = readAnchorInDir(dir);
      if (found) return found;
      // Stop at repository root or user home so an unanchored nested repo never inherits a parent repo's project
      if (dir === homeDir || isRepoRootDir(dir)) break;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  } catch {
    return null;
  }
}`;

const SHARED_DELIVERABLE_CLASSIFIER_SRC = `const IGNORED_FILES = new Set([
  'readme.md',
  'changelog.md',
  'contributing.md',
  'license.md',
  'security.md',
  'code_of_conduct.md',
  'agents.md',
  'gemini.md',
  'claude.md',
  'skill.md',
  'next.md',
  'product.md',
  'review.md',
  'todo.md',
  'task.md',
  'implementation_plan.md',
  'learning_proposal.md',
  'index.html',
  '404.html',
  'offline.html',
]);

const INTERNAL_WORKFLOW_ARTIFACTS = new Set([
  'learning_proposal.md',
  'task.md',
  'implementation_plan.md',
]);

const REPORT_NAME_RE =
  /(^|[-_.\\s])(report|summary|eval|evaluation|audit|plan|research|brief|scorecard|analysis|proposal|findings|synthesis|retrospective|postmortem|walkthrough|review|spec|blueprint|roadmap|strategy|benchmark|comparison|architecture|design|guide|primer|overview|study|recap|handoff|memo|deck|checklist|matrix)([-_.\\s.]|$)/i;

const BRAIN_ARTIFACT_RE =
  /(?:^|\\/)\\.gemini\\/antigravity(?:-[a-z0-9_-]+)?\\/brain\\/[^/]+\\/[^/]+\\.(?:md|html?)$/i;

const ALWAYS_IGNORED_DIR_RE =
  /(?:^|\\/)(\\.gemini\\/config|\\.claude|\\.codex|\\.git|node_modules|scratch|\\.system_generated|site\\/docs-src|docs|skills|templates|fixtures|examples|__tests__|tests|e2e|storybook)\\//i;

const TEMP_DIR_RE = /^(?:\\/(?:private\\/)?(?:tmp|var\\/(?:folders|tmp))\\/|\\$\\{?TMPDIR\\}?\\/)/i;

const WEB_SOURCE_DIR_RE =
  /(?:^|\\/)((?:apps|packages)\\/[^/]+\\/)?(app|src|views|pages|components|layouts|partials|ui|public|dist|build|out|web|client|frontend|static|assets|site|www|htdocs)\\//i;

const REPORT_DIR_RE =
  /(?:^|\\/)(reports|briefs|reviews|audits|research|scans|deliverables|findings)\\//i;

function findGitRootNear(startDir) {
  try {
    let dir = resolve(startDir);
    const homeDir = resolve(homedir());
    for (let depth = 0; depth < 6; depth += 1) {
      try {
        lstatSync(join(dir, '.git'));
        return dir;
      } catch {
        // continue walking
      }
      if (dir === homeDir) break;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // ignore
  }
  return null;
}

function classifyDeliverable(rawPath, userFacingArtifact, opts) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const normalized = rawPath.replace(/\\\\/g, '/');
  const name = basename(normalized);
  const lower = name.toLowerCase();
  if (!name) return null;
  const isMd = lower.endsWith('.md');
  const isHtml = lower.endsWith('.html') || lower.endsWith('.htm');
  if (!isMd && !isHtml) return null;
  if (lower.endsWith('.template.html')) return null;

  // Never block internal slash-command / agent workflow artifacts (learning_proposal.md, task.md, implementation_plan.md)
  if (INTERNAL_WORKFLOW_ARTIFACTS.has(lower)) {
    return null;
  }
  if (/^\\$\\{?TMPDIR\\}?\\//i.test(normalized)) {
    return null;
  }

  let checkPath = normalized;
  let insideCwd = false;
  let resolvedCandidate = null;
  if (opts && typeof opts.cwd === 'string' && opts.cwd.trim()) {
    try {
      const baseDir = resolve(opts.cwd);
      resolvedCandidate = resolve(baseDir, rawPath);
      const rel = relative(baseDir, resolvedCandidate).replace(/\\\\/g, '/');
      if (rel && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('/')) {
        insideCwd = true;
        // Preserve nested repo subdirectories (e.g. cwd=/repo/scratch or /repo/src/components)
        // without inheriting unrelated ancestor names outside the workspace/temp root.
        const gitRoot = findGitRootNear(baseDir);
        if (gitRoot) {
          const repoRel = relative(gitRoot, resolvedCandidate).replace(/\\\\/g, '/');
          if (repoRel && !repoRel.startsWith('../') && !repoRel.startsWith('/')) {
            checkPath = repoRel;
          } else {
            checkPath = rel;
          }
        } else {
          const tmpBase = resolve(tmpdir());
          const tmpRel = relative(tmpBase, resolvedCandidate).replace(/\\\\/g, '/');
          if (tmpRel && !tmpRel.startsWith('../') && !tmpRel.startsWith('/')) {
            checkPath = tmpRel;
          } else {
            checkPath = resolvedCandidate.replace(/\\\\/g, '/');
          }
        }
      }
    } catch {
      // fall back to raw normalized path
    }
  }

  if (ALWAYS_IGNORED_DIR_RE.test(checkPath)) {
    return null;
  }
  if (!insideCwd && TEMP_DIR_RE.test(normalized)) {
    return null;
  }

  // Check Antigravity brain artifacts BEFORE IGNORED_FILES so user-facing review.md artifacts are caught,
  // while respecting explicit UserFacing: false internal artifacts.
  if (userFacingArtifact === true) {
    return { kind: 'artifact', name };
  }
  if (BRAIN_ARTIFACT_RE.test(normalized)) {
    if (userFacingArtifact === false) return null;
    return { kind: 'artifact', name };
  }
  if (normalized.includes('/.gemini/')) return null;

  // In PreToolUse, never block updating/overwriting an already-existing repo file (e.g. extension/popup.html)
  if (opts && opts.allowExistingFile) {
    try {
      const candidate = resolvedCandidate || resolve(rawPath);
      if (existsSync(candidate)) return null;
    } catch {
      // fall through
    }
  }

  const inReportDir = REPORT_DIR_RE.test(checkPath);
  if (isHtml) {
    if (inReportDir) {
      return { kind: 'html', name };
    }
    if (IGNORED_FILES.has(lower)) return null;
    if (!WEB_SOURCE_DIR_RE.test(checkPath)) {
      return { kind: 'html', name };
    }
    return null;
  }

  if (IGNORED_FILES.has(lower)) return null;
  if (REPORT_NAME_RE.test(name) || inReportDir) {
    return { kind: 'markdown', name };
  }
  return null;
}

function stripHeredocBodies(cmd) {
  const lines = cmd.split(/\\r?\\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    out.push(line);
    // Match real heredocs (<< or <<-) while ignoring bash here-strings (<<<)
    const heredocs = [];
    const re = /(?<!<)<<(?!<)(-?)\\s*(?:'([A-Za-z0-9_.-]+)'|"([A-Za-z0-9_.-]+)"|([A-Za-z0-9_.-]+))/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      heredocs.push({ stripTabs: m[1] === '-', delim: m[2] || m[3] || m[4] });
    }
    i += 1;
    for (const hd of heredocs) {
      while (i < lines.length) {
        const candidate = hd.stripTabs ? lines[i].replace(/^\\t+/, '') : lines[i];
        i += 1;
        if (candidate === hd.delim) break;
      }
    }
  }
  return out.join('\\n');
}

function tokenizeShellSegment(segment) {
  const tokens = [];
  let i = 0;
  const len = segment.length;
  while (i < len) {
    while (i < len && /\\s/.test(segment[i])) i += 1;
    if (i >= len) break;
    const startIdx = i;

    // Combined stdout+stderr redirect (&>, &>>, &>|) writes to a file
    if (segment[i] === '&' && segment[i + 1] === '>') {
      let op = '&>';
      i += 2;
      if (segment[i] === '>' || segment[i] === '|') {
        op += segment[i];
        i += 1;
      }
      tokens.push({ kind: 'redir', value: op });
      continue;
    }

    // Skip non-redirect grouping/background operators so cursor always advances cleanly
    if (/[&()|;]/.test(segment[i])) {
      i += 1;
      continue;
    }

    // Descriptor duplication (>&2, >&-, 1>&2) is not a file write
    if (
      (segment[i] === '>' && segment[i + 1] === '&') ||
      (segment[i] === '1' && segment[i + 1] === '>' && segment[i + 2] === '&')
    ) {
      i += segment[i] === '1' ? 3 : 2;
      while (i < len && !/[\\s;|&()]/.test(segment[i])) i += 1;
      continue;
    }

    // Detect unquoted output redirection operator (>, >>, >|, 1>, 1>>, 1>|)
    if (segment[i] === '>' || (segment[i] === '1' && segment[i + 1] === '>')) {
      let op = '';
      if (segment[i] === '1') {
        op += '1';
        i += 1;
      }
      op += '>';
      i += 1;
      if (segment[i] === '>' || segment[i] === '|') {
        op += segment[i];
        i += 1;
      }
      tokens.push({ kind: 'redir', value: op });
      continue;
    }

    // stderr redirection (2>file, 2>>file, 2>&1) — skip operator and its target/fd cleanly
    if (segment[i] === '2' && segment[i + 1] === '>') {
      i += 2;
      if (segment[i] === '>' || segment[i] === '|') i += 1;
      if (segment[i] === '&') {
        i += 1;
        while (i < len && !/[\\s;|&()]/.test(segment[i])) i += 1;
      } else {
        while (i < len && /\\s/.test(segment[i])) i += 1;
        while (i < len && !/[\\s;|&()]/.test(segment[i])) i += 1;
      }
      continue;
    }

    let word = '';
    let hadQuotes = false;
    while (i < len && !/[\\s;|&()]/.test(segment[i])) {
      const ch = segment[i];
      if (ch === '>') {
        // Unquoted '>' ends the current word (handles both echo ok>report.md and echo "ok">report.md)
        break;
      }
      if (ch === "'" || ch === '"') {
        hadQuotes = true;
        const quote = ch;
        i += 1;
        while (i < len && segment[i] !== quote) {
          if (quote === '"' && segment[i] === '\\\\' && i + 1 < len) {
            i += 1;
          }
          word += segment[i];
          i += 1;
        }
        if (i < len && segment[i] === quote) i += 1;
      } else if (ch === '\\\\' && i + 1 < len) {
        i += 1;
        word += segment[i];
        i += 1;
      } else {
        word += ch;
        i += 1;
      }
    }
    if (word) {
      if (!hadQuotes && (word === '1' || word === '2') && segment[i] === '>') {
        if (word === '2') {
          i += 1;
          if (segment[i] === '>' || segment[i] === '|') i += 1;
          if (segment[i] === '&') {
            i += 1;
            while (i < len && !/[\\s;|&()]/.test(segment[i])) i += 1;
          } else {
            while (i < len && /\\s/.test(segment[i])) i += 1;
            while (i < len && !/[\\s;|&()]/.test(segment[i])) i += 1;
          }
        } else {
          let op = '1>';
          i += 1;
          if (segment[i] === '>' || segment[i] === '|') {
            op += segment[i];
            i += 1;
          }
          if (segment[i] !== '&') {
            tokens.push({ kind: 'redir', value: op });
          } else {
            i += 1;
            while (i < len && !/[\\s;|&()]/.test(segment[i])) i += 1;
          }
        }
      } else {
        tokens.push({ kind: 'word', value: word, quoted: hadQuotes });
      }
    }
    // Safety invariant: always advance at least one character so infinite loops are impossible
    if (i === startIdx) {
      i += 1;
    }
  }
  return tokens;
}

function splitShellCommands(cmd) {
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === '\\\\' && i + 1 < cmd.length) {
        i += 1;
        cur += cmd[i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\\\\' && i + 1 < cmd.length) {
      cur += ch + cmd[i + 1];
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '\\n' || ch === '|') {
      if (ch === '|' && i > 0 && cmd[i - 1] === '>') {
        // clobber operator >| stays inside the same segment
        cur += ch;
        continue;
      }
      if (cur.trim()) segments.push(cur);
      cur = '';
      if (ch === '|' && cmd[i + 1] === '|') i += 1;
      continue;
    }
    if (ch === '&' && cmd[i + 1] === '&') {
      if (cur.trim()) segments.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur);
  return segments;
}

function isTargetDocExtension(p) {
  return /\\.(?:md|html?)$/i.test(p);
}

function extractShellWriteTargets(cmd) {
  if (typeof cmd !== 'string' || !cmd.trim()) return [];
  const cleaned = stripHeredocBodies(cmd);
  const targets = [];
  const seen = new Set();
  const addTarget = (p) => {
    if (!p || !isTargetDocExtension(p) || seen.has(p)) return;
    seen.add(p);
    targets.push(p);
  };
  for (const seg of splitShellCommands(cleaned)) {
    const tokens = tokenizeShellSegment(seg);
    let cmdIdx = 0;
    while (
      cmdIdx < tokens.length &&
      tokens[cmdIdx].kind === 'word' &&
      (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx].value) ||
        tokens[cmdIdx].value === 'sudo' ||
        tokens[cmdIdx].value === 'command' ||
        tokens[cmdIdx].value === 'env')
    ) {
      cmdIdx += 1;
    }
    const isTeeCmd =
      cmdIdx < tokens.length &&
      tokens[cmdIdx].kind === 'word' &&
      !tokens[cmdIdx].quoted &&
      (tokens[cmdIdx].value === 'tee' || tokens[cmdIdx].value.endsWith('/tee'));

    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].kind === 'redir' && i + 1 < tokens.length && tokens[i + 1].kind === 'word') {
        addTarget(tokens[i + 1].value);
        i += 1;
        continue;
      }
      if (isTeeCmd && i > cmdIdx && tokens[i].kind === 'word' && !tokens[i].value.startsWith('-')) {
        addTarget(tokens[i].value);
      }
    }
  }
  return targets;
}

function extractPatchAddedPaths(patchText) {
  if (typeof patchText !== 'string' || !patchText) return [];
  const targets = [];
  const re = /^\\*\\*\\*\\s+Add File:\\s+(.+?)\\s*$/gm;
  let m;
  while ((m = re.exec(patchText)) !== null) {
    if (m[1]) targets.push(m[1].trim());
  }
  return targets;
}`;

const SHARED_TRANSCRIPT_READER_SRC = `const MAX_TRANSCRIPT_TAIL_BYTES = 1024 * 1024;

const INJECTED_USER_PREFIXES = [
  /^<(?:local-command|system-reminder|task-notification|user-prompt-submit-hook|SYSTEM_MESSAGE|environment_details|environment_context|teammate-message|antml_)/i,
  /^# AGENTS\\.md instructions/i,
  /^This session is being continued from a previous conversation\\b/i,
  /^The user hasn't heard from you\\b/i,
  /^\\[Request interrupted by user/i,
];

function isInjectedUserMessage(txt) {
  const t = txt.trim();
  if (!t) return true;
  return INJECTED_USER_PREFIXES.some((re) => re.test(t));
}

function readTranscriptTail(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\\0')) return null;
  let fd = null;
  try {
    const pre = lstatSync(filePath);
    if (pre.isSymbolicLink() || !pre.isFile()) return null;
    const noFollow = fsConstants.O_NOFOLLOW ?? 0;
    fd = openSync(filePath, fsConstants.O_RDONLY | noFollow);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size <= 0) return null;
    const offset = Math.max(0, st.size - MAX_TRANSCRIPT_TAIL_BYTES);
    const len = st.size - offset;
    const buf = Buffer.alloc(len);
    let read = 0;
    while (read < len) {
      const n = readSync(fd, buf, read, len - read, offset + read);
      if (n <= 0) break;
      read += n;
    }
    return { text: buf.subarray(0, read).toString('utf8'), truncatedHead: offset > 0 };
  } catch {
    return null;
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

function parseJsonlTail(tail) {
  const lines = tail.text.split(/\\r?\\n/);
  if (tail.truncatedHead && lines.length > 0) lines.shift();
  const entries = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // ignore malformed line
    }
  }
  return entries;
}

function extractTextParts(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((p) => p && typeof p === 'object' && ['text', 'output_text', 'input_text'].includes(p.type))
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .filter(Boolean)
    .join('\\n');
}

function unwrapArgString(v) {
  if (typeof v !== 'string') return '';
  const trimmed = v.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed === 'string' ? parsed : trimmed;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function unwrapArgObject(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function extractHumanUserText(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.type === 'USER_INPUT') {
    const txt = typeof entry.content === 'string' ? entry.content : extractTextParts(entry.content);
    return txt.trim() && !isInjectedUserMessage(txt) ? txt.trim() : null;
  }
  if (
    entry.type === 'user' &&
    entry.isMeta !== true &&
    entry.isSidechain !== true &&
    entry.isCompactSummary !== true &&
    entry.message &&
    entry.message.role !== 'assistant'
  ) {
    const txt = extractTextParts(entry.message.content);
    return txt.trim() && !isInjectedUserMessage(txt) ? txt.trim() : null;
  }
  if (
    entry.type === 'response_item' &&
    entry.payload &&
    entry.payload.type === 'message' &&
    entry.payload.role === 'user'
  ) {
    const txt = extractTextParts(entry.payload.content);
    return txt.trim() && !isInjectedUserMessage(txt) ? txt.trim() : null;
  }
  if (entry.type === 'event_msg' && entry.payload && entry.payload.type === 'user_message') {
    const txt =
      typeof entry.payload.message === 'string'
        ? entry.payload.message
        : extractTextParts(entry.payload.message);
    return txt.trim() && !isInjectedUserMessage(txt) ? txt.trim() : null;
  }
  return null;
}

function readTranscriptContextForPreTool(transcriptPath) {
  const tail = readTranscriptTail(transcriptPath);
  if (!tail) return { readable: false, recentPrompts: [], turnEntries: [] };
  const entries = parseJsonlTail(tail);
  const recentPrompts = [];
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const txt = extractHumanUserText(entries[i]);
    if (txt) {
      if (lastUserIdx === -1) lastUserIdx = i;
      recentPrompts.push(txt);
      if (recentPrompts.length >= 2) break;
    }
  }
  return {
    readable: true,
    recentPrompts,
    turnEntries: lastUserIdx >= 0 ? entries.slice(lastUserIdx + 1) : [],
  };
}

function wasFileAlreadyBlockedInTurn(turnEntries, fileName) {
  if (!Array.isArray(turnEntries) || !fileName) return false;
  const marker = 'Blocked local';
  for (const entry of turnEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const rawText =
      (typeof entry.content === 'string' && entry.content) ||
      (entry.type === 'user' && Array.isArray(entry.message?.content)
        ? entry.message.content
            .filter((p) => p?.type === 'tool_result')
            .map((p) => extractTextParts(p.content))
            .join('\\n')
        : '') ||
      (entry.type === 'response_item' &&
      (entry.payload?.type === 'function_call_output' ||
        entry.payload?.type === 'custom_tool_call_output')
        ? extractTextParts(entry.payload.output)
        : '');
    if (rawText.includes(marker) && rawText.includes(fileName)) {
      return true;
    }
  }
  return false;
}`;

/**
 * Layer 1a: SessionStart orientation hook for Antigravity, Claude Code, and Codex CLI.
 */
export function buildSessionOrientHook(format: HookClientFormat): string {
  const emitSuccess =
    format === 'antigravity'
      ? `process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] }) + '\\n');`
      : format === 'codex'
        ? `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: message } }) + '\\n');`
        : `process.stdout.write(message + '\\n');`;
  const emitFallback =
    format === 'claude' ? '' : `process.stdout.write('{}\\n');`;

  return `#!/usr/bin/env node
${MANAGED_HOOK_MARKER}
// Lightweight SessionStart hook: reminds connected agents to use Pharos proactively
// at the start of substantive work (never makes network calls or reads secrets).
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const MAX_STDIN_BYTES = 65536;
${SHARED_WORKSPACE_ANCHOR_SRC}

const chunks = [];
let totalBytes = 0;
let truncated = false;
process.stdin.on('data', (chunk) => {
  if (truncated) return;
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  totalBytes += buf.length;
  if (totalBytes > MAX_STDIN_BYTES) {
    truncated = true;
    chunks.length = 0;
    return;
  }
  chunks.push(buf);
});
process.stdin.on('end', () => {
  try {
    if (truncated) {
      ${emitFallback}
      return;
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      ${emitFallback}
      return;
    }
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      ${emitFallback}
      return;
    }
    const wsDir =
      (typeof payload.cwd === 'string' && payload.cwd.trim()) ||
      (Array.isArray(payload.workspacePaths)
        ? payload.workspacePaths.find((p) => typeof p === 'string' && p.trim()) || ''
        : '') ||
      process.cwd();
    const projectId = detectWorkspaceProjectId(wsDir);
    const message = projectId
      ? '[Pharos] Pharos MCP is connected and anchored to workspace project "' +
        projectId +
        '". For substantive multi-step work, call pharos:project_snapshot and pharos:list_inbox once at session start, claim and update milestones via pharos:upsert_progress, publish owner-facing reports, audits, plans, reviews, and analyses directly via pharos:publish_document with concrete visual examples (do NOT dump long reports into chat, standalone local HTML/Markdown files, or Markdown artifacts — keep chat replies short and point to the Pharos report title), and surface owner choices via pharos:ask_decision (always use human-readable titles in replies, never raw IDs). Skip Pharos writes for trivial one-off Q&A.'
      : '[Pharos] Pharos MCP is connected. For substantive multi-step work, call pharos:list_projects and pharos:list_inbox once to map to the right project (or start one with pharos:upsert_progress), keep active milestones updated, publish owner-facing reports, audits, plans, reviews, and analyses directly via pharos:publish_document with concrete visual examples (do NOT dump long reports into chat, standalone local HTML/Markdown files, or Markdown artifacts — keep chat replies short and point to the Pharos report title), and surface owner choices via pharos:ask_decision (always use human-readable titles in replies, never raw IDs). Skip Pharos writes for trivial one-off Q&A.';
    ${emitSuccess}
  } catch {
    ${emitFallback}
  }
});
`;
}

/**
 * Layer 1b: Lightweight per-turn Pharos steering cue.
 * - Antigravity: PreInvocation gated strictly on invocationNum === 0 (once per user turn).
 * - Claude Code & Codex: UserPromptSubmit (fires naturally once per user prompt).
 */
export function buildTurnCueHook(format: HookClientFormat): string {
  const gateInvocation =
    format === 'antigravity'
      ? `if (payload.invocationNum !== 0) {
      process.stdout.write('{}\\n');
      return;
    }`
      : '';
  const emitCue =
    format === 'antigravity'
      ? `process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: cue } }] }) + '\\n');`
      : `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: cue } }) + '\\n');`;

  return `#!/usr/bin/env node
${MANAGED_HOOK_MARKER}
// Lightweight per-turn Pharos steering cue: pins the workspace Pharos project right before
// drafting substantive responses so long sessions never drift back to chat walls or local files.
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const MAX_STDIN_BYTES = 65536;
${SHARED_OPT_OUT_AND_INTENT_SRC}
${SHARED_WORKSPACE_ANCHOR_SRC}

const PHAROS_WORK_HINT_RE = /\\b(pharos|decision|milestone|task|stage|roadmap|release|deploy|build|fix|implement|design|ship|status|progress)\\b/i;

const chunks = [];
let totalBytes = 0;
let truncated = false;
process.stdin.on('data', (chunk) => {
  if (truncated) return;
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  totalBytes += buf.length;
  if (totalBytes > MAX_STDIN_BYTES) {
    truncated = true;
    chunks.length = 0;
    return;
  }
  chunks.push(buf);
});

process.stdin.on('end', () => {
  try {
    if (truncated) {
      process.stdout.write('{}\\n');
      return;
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      process.stdout.write('{}\\n');
      return;
    }
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      process.stdout.write('{}\\n');
      return;
    }
    ${gateInvocation}

    const promptText = (
      (typeof payload.lastUserInput === 'string' && payload.lastUserInput) ||
      (typeof payload.prompt === 'string' && payload.prompt) ||
      (typeof payload.user_prompt === 'string' && payload.user_prompt) ||
      ''
    ).trim();
    if (!promptText || SLASH_COMMAND_RE.test(promptText) || CHAT_ONLY_OPT_OUT_RE.test(promptText)) {
      process.stdout.write('{}\\n');
      return;
    }
    if (
      promptText.length < 24 &&
      !REPORT_INTENT_RE.test(promptText) &&
      !PHAROS_WORK_HINT_RE.test(promptText)
    ) {
      process.stdout.write('{}\\n');
      return;
    }

    const wsDir =
      (typeof payload.cwd === 'string' && payload.cwd.trim()) ||
      (Array.isArray(payload.workspacePaths)
        ? payload.workspacePaths.find((p) => typeof p === 'string' && p.trim()) || ''
        : '') ||
      process.cwd();
    const projectId = detectWorkspaceProjectId(wsDir);
    const cue = projectId
      ? '[Pharos] Active workspace project: "' +
        projectId +
        '". Deliver any report, audit, plan, or analysis via pharos:publish_document with concrete visual examples (not chat walls or local files), post owner choices via pharos:ask_decision, and keep chat replies concise.'
      : '[Pharos] Pharos MCP is active. Deliver any report, audit, plan, or analysis via pharos:publish_document with concrete visual examples (not chat walls or local files), post owner choices via pharos:ask_decision, and keep chat replies concise.';
    ${emitCue}
  } catch {
    process.stdout.write('{}\\n');
  }
});
`;
}

/**
 * Layer 2: PreToolUse hard-deny guard preventing stray new local report/HTML/artifact writes
 * before they touch disk, across Antigravity, Claude Code, and Codex CLI.
 */
export function buildPreToolGuardHook(format: HookClientFormat): string {
  const emitDeny =
    format === 'antigravity'
      ? `process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\\n');`
      : `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }) + '\\n');`;

  return `#!/usr/bin/env node
${MANAGED_HOOK_MARKER}
// PreToolUse hard-deny hook: stops agents from writing new report-shaped local Markdown/HTML
// files or user-facing Markdown artifacts before they hit disk, redirecting straight to Pharos.
// Always allows explicit user opt-outs, existing repo files, docs/, scratch/tmp staging,
// files explicitly named by the user, /learn workflows, and retries after 1 deny per path.
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

const MAX_FULL_JSON_BYTES = 8 * 1024 * 1024;
${SHARED_OPT_OUT_AND_INTENT_SRC}
${SHARED_DELIVERABLE_CLASSIFIER_SRC}
${SHARED_TRANSCRIPT_READER_SRC}

const chunks = [];
let totalBytes = 0;
let truncated = false;
process.stdin.on('data', (chunk) => {
  if (truncated) return;
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  totalBytes += buf.length;
  if (totalBytes > MAX_FULL_JSON_BYTES) {
    truncated = true;
    chunks.length = 0;
    return;
  }
  chunks.push(buf);
});

process.stdin.on('end', () => {
  try {
    if (truncated) {
      process.stdout.write('{}\\n');
      return;
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      process.stdout.write('{}\\n');
      return;
    }
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      process.stdout.write('{}\\n');
      return;
    }

    const transcriptPath =
      (typeof payload.transcriptPath === 'string' && payload.transcriptPath) ||
      (typeof payload.transcript_path === 'string' && payload.transcript_path) ||
      '';
    const directPrompt = (
      (typeof payload.lastUserInput === 'string' && payload.lastUserInput) ||
      (typeof payload.prompt === 'string' && payload.prompt) ||
      ''
    ).trim();

    const txContext = transcriptPath
      ? readTranscriptContextForPreTool(transcriptPath)
      : { readable: false, recentPrompts: [], turnEntries: [] };

    // Fail open if a transcript was provided yet no human prompt appears in the 1 MiB tail
    // (guarantees long turns never silently drop an explicit user opt-out).
    if (!directPrompt && transcriptPath && txContext.recentPrompts.length === 0) {
      process.stdout.write('{}\\n');
      return;
    }

    const recentPrompts = [];
    if (directPrompt) recentPrompts.push(directPrompt);
    for (const p of txContext.recentPrompts) {
      if (p && !recentPrompts.includes(p)) recentPrompts.push(p);
    }

    for (const prompt of recentPrompts) {
      if (CHAT_ONLY_OPT_OUT_RE.test(prompt) || LEARN_COMMAND_RE.test(prompt)) {
        process.stdout.write('{}\\n');
        return;
      }
    }

    const cwd =
      (typeof payload.cwd === 'string' && payload.cwd.trim()) ||
      (Array.isArray(payload.workspacePaths)
        ? payload.workspacePaths.find((p) => typeof p === 'string' && p.trim()) || ''
        : '') ||
      process.cwd();

    const toolName =
      (typeof payload?.toolCall?.name === 'string' && payload.toolCall.name) ||
      (typeof payload.tool_name === 'string' && payload.tool_name) ||
      '';
    const args =
      unwrapArgObject(payload?.toolCall?.args) ||
      unwrapArgObject(payload.tool_input) ||
      {};

    const candidates = [];
    if (toolName === 'write_file' || toolName === 'Write') {
      const p = unwrapArgString(args.Path || args.file_path || args.path);
      const meta = unwrapArgObject(args.ArtifactMetadata);
      const userFacingArtifact =
        meta && typeof meta.UserFacing === 'boolean' ? meta.UserFacing : undefined;
      if (p) candidates.push({ path: p, userFacingArtifact });
    } else if (toolName === 'apply_patch') {
      const rawToolInput = payload?.toolCall?.args ?? payload.tool_input;
      const patchText =
        (typeof rawToolInput === 'string' && rawToolInput.includes('*** Begin Patch')
          ? rawToolInput
          : '') ||
        (typeof args.command === 'string' && args.command) ||
        (typeof args.input === 'string' && args.input) ||
        (typeof args.patch === 'string' && args.patch) ||
        '';
      for (const p of extractPatchAddedPaths(patchText)) {
        candidates.push({ path: p, userFacingArtifact: undefined });
      }
    } else if (
      toolName === 'run_command' ||
      toolName === 'Bash' ||
      toolName === 'exec_command' ||
      toolName === 'shell_command'
    ) {
      const cmd = unwrapArgString(args.CommandLine || args.cmd || args.command);
      for (const p of extractShellWriteTargets(cmd)) {
        candidates.push({ path: p, userFacingArtifact: undefined });
      }
    }

    for (const c of candidates) {
      const match = classifyDeliverable(c.path, c.userFacingArtifact, {
        cwd,
        allowExistingFile: true,
      });
      if (!match) continue;
      if (promptExplicitlyNamesFile(recentPrompts, match.name)) continue;
      if (wasFileAlreadyBlockedInTurn(txContext.turnEntries, match.name)) continue;
      const reason =
        match.kind === 'artifact'
          ? '[Pharos] Blocked local Markdown/HTML artifact (' +
            match.name +
            '). Pharos-first policy is active — load the pharos-reporter skill and publish this deliverable directly to Pharos via pharos:publish_document with concrete visual proof (stage temporary HTML under scratch/ if running pharos check or Impulse embed first), then reply concisely in chat pointing to the Pharos report title.'
          : '[Pharos] Blocked local deliverable write (' +
            match.name +
            '). Pharos-first policy is active — publish reports, audits, plans, and briefs directly via pharos:publish_document (or stage temporary HTML under scratch/ before pharos check --strict) rather than writing stray local ' +
            (match.kind === 'html' ? 'HTML' : 'Markdown') +
            ' deliverables. If Pharos MCP is unavailable or the owner explicitly requested a local file, retry once or note "local file" in the prompt.';
      ${emitDeny}
      return;
    }

    process.stdout.write('{}\\n');
  } catch {
    process.stdout.write('{}\\n');
  }
});
`;
}

/**
 * Layer 3: Antigravity PostToolUse backup report-nudge hook (preserves backward compatibility).
 */
export function buildAntigravityReportNudgeHook(): string {
  return `#!/usr/bin/env node
${MANAGED_HOOK_MARKER}
// Lightweight PostToolUse hook for Antigravity: nudges agents to publish owner-facing
// Markdown, standalone HTML, or brain artifact deliverables to Pharos without interrupting
// normal code or docs edits. Uses strict JSON validation up to 8 MB and fails open on overflow.
import { existsSync, lstatSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

const MAX_FULL_JSON_BYTES = 8 * 1024 * 1024;
${SHARED_DELIVERABLE_CLASSIFIER_SRC}

const chunks = [];
let totalBytes = 0;
let truncated = false;

process.stdin.on('data', (chunk) => {
  if (truncated) return;
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  totalBytes += buf.length;
  if (totalBytes > MAX_FULL_JSON_BYTES) {
    truncated = true;
    chunks.length = 0;
    return;
  }
  chunks.push(buf);
});

process.stdin.on('end', () => {
  try {
    if (truncated) {
      process.stdout.write('{}\\n');
      return;
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      process.stdout.write('{}\\n');
      return;
    }
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.error) {
      process.stdout.write('{}\\n');
      return;
    }
    const args = payload?.toolCall?.args || {};
    const filePath = String(args.Path || args.path || '');
    const meta = args?.ArtifactMetadata;
    const userFacingArtifact =
      meta && typeof meta.UserFacing === 'boolean' ? meta.UserFacing : undefined;

    const match = classifyDeliverable(filePath, userFacingArtifact, {
      cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
      allowExistingFile: false,
    });
    if (!match) {
      process.stdout.write('{}\\n');
      return;
    }

    let message;
    if (match.kind === 'artifact') {
      message =
        'Created artifact (' +
        match.name +
        ').\\n\\n[Pharos] Pharos MCP is connected — unless the owner explicitly requested a local artifact only, do NOT deliver reports, audits, plans, or analyses only as Antigravity Markdown artifacts. Load the pharos-reporter skill and publish a calm visual brief directly to Pharos via pharos:publish_document (and attach any source file via pharos:attach_file if needed), then reply concisely in chat pointing the owner to the Pharos report title.';
    } else if (match.kind === 'html') {
      message =
        'Created local HTML file (' +
        match.name +
        ').\\n\\n[Pharos] Pharos MCP is connected — unless the owner explicitly requested a local HTML file only, publish this visual brief directly into Pharos via pharos:publish_document (load the pharos-reporter skill) so the owner can read, comment, and track revisions in Pharos.';
    } else {
      message =
        'Created file (' +
        match.name +
        ').\\n\\n[Pharos] You wrote a local Markdown deliverable (' +
        match.name +
        '). Unless the owner explicitly requested a local file only, register it with pharos:attach_file and publish a calm visual brief via pharos:publish_document (load the pharos-reporter skill) rather than leaving it only in a local file.';
    }
    process.stdout.write(JSON.stringify({ overwriteResult: message }) + '\\n');
  } catch {
    process.stdout.write('{}\\n');
  }
});
`;
}

/**
 * Layer 4: Tightened Stop delivery guard for Antigravity, Claude Code, and Codex CLI.
 * Catches unpublished local deliverables, structured/long chat report walls, and unposted
 * multi-option decision questions dumped in chat. Respects continuationActive / stop_hook_active
 * (at most 1 nudge per turn), slash commands, read-only reviews, and explicit user opt-outs.
 */
export function buildDeliveryGuardHook(format: HookClientFormat): string {
  const stopGuardPrelude =
    format === 'antigravity'
      ? `if (
      payload.terminationReason !== 'NO_TOOL_CALL' ||
      payload.fullyIdle === false ||
      payload.continuationActive === true
    ) {
      process.stdout.write('{}\\n');
      return;
    }`
      : `if (payload.stop_hook_active === true) {
      process.stdout.write('{}\\n');
      return;
    }`;

  const blockDecision = format === 'antigravity' ? 'continue' : 'block';

  return `#!/usr/bin/env node
${MANAGED_HOOK_MARKER}
// Stop delivery-guard hook: catches multi-section reports dumped in chat, unposted
// multi-option decision questions, and local report files written without publish_document.
// Always runs at most once per turn (continuationActive / stop_hook_active), skips subagents,
// slash commands, read-only reviews, and opt-outs, and fails open on malformed transcripts.
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

const MAX_STDIN_BYTES = 65536;
${SHARED_OPT_OUT_AND_INTENT_SRC}
${SHARED_DELIVERABLE_CLASSIFIER_SRC}
${SHARED_TRANSCRIPT_READER_SRC}

function isActualPharosPublishCall(name, rawArgs) {
  const args = unwrapArgObject(rawArgs) || {};
  let publishArgs = null;
  if (
    name === 'publish_document' ||
    name === 'pharos:publish_document' ||
    name === 'mcp__pharos__publish_document'
  ) {
    publishArgs = args;
  } else if (name === 'call_mcp_tool') {
    const serverName = unwrapArgString(args.ServerName || args.serverName).toLowerCase();
    const toolName = unwrapArgString(args.ToolName || args.toolName);
    if (serverName === 'pharos' && toolName === 'publish_document') {
      publishArgs = unwrapArgObject(args.Arguments || args.arguments) || {};
    }
  }
  if (!publishArgs) return false;
  const hasHtml = Boolean(unwrapArgString(publishArgs.html));
  const hasUploadId = Boolean(unwrapArgString(publishArgs.htmlUploadId));
  if (publishArgs.prepareHtmlUpload && !hasHtml && !hasUploadId) {
    return false;
  }
  return hasHtml || hasUploadId;
}

function isPharosAskDecisionCall(name, rawArgs) {
  if (
    name === 'ask_decision' ||
    name === 'pharos:ask_decision' ||
    name === 'mcp__pharos__ask_decision'
  ) {
    return true;
  }
  if (name === 'call_mcp_tool') {
    const args = unwrapArgObject(rawArgs) || {};
    const serverName = unwrapArgString(args.ServerName || args.serverName).toLowerCase();
    const toolName = unwrapArgString(args.ToolName || args.toolName);
    return serverName === 'pharos' && toolName === 'ask_decision';
  }
  return false;
}

function isInteractiveAskTool(name) {
  return name === 'ask_question' || name === 'AskUserQuestion';
}

function isChatReportDump(content, reportIntent) {
  if (!content || typeof content !== 'string') return false;
  const prose = content
    .replace(/\`\`\`[\\s\\S]*?\`\`\`/g, ' ')
    .replace(/~~~[\\s\\S]*?~~~/g, ' ')
    .replace(/\`[^\`\\n]+\`/g, ' ');
  const words = prose.trim().split(/\\s+/).filter(Boolean).length;
  const headings = (prose.match(/^#{1,4}\\s+\\S/gm) || []).length;
  const tableRows = (prose.match(/^\\|.+\\|\\s*$/gm) || []).length;

  if (words >= 520) return true;
  if (reportIntent && words >= 240) return true;
  if (headings >= 2 && words >= 220) return true;
  if (tableRows >= 4 && words >= 160) return true;
  return false;
}

function isMultiOptionDecisionInChat(content) {
  if (!content || typeof content !== 'string') return false;
  const prose = content
    .replace(/\`\`\`[\\s\\S]*?\`\`\`/g, ' ')
    .replace(/~~~[\\s\\S]*?~~~/g, ' ');
  if (!prose.includes('?')) return false;
  const choiceQuestion =
    /\\b(which\\s+option|pick\\s+one|choose\\s+(?:between|one|an?)|would\\s+you\\s+prefer|prefer\\s+option|which\\s+approach|which\\s+direction|which\\s+do\\s+you\\s+want|how\\s+should\\s+we|should\\s+we\\s+(?:go\\s+with|use|take|pick)|select\\s+one|reply\\s+with)\\b/i.test(
      prose,
    );
  if (!choiceQuestion) return false;

  const hasOptionAB = /\\bOption\\s+A\\b/i.test(prose) && /\\bOption\\s+B\\b/i.test(prose);
  const hasOption12 = /\\bOption\\s+1\\b/i.test(prose) && /\\bOption\\s+2\\b/i.test(prose);
  if (hasOptionAB || hasOption12) return true;

  const boldChoices = (prose.match(/^\\s*(?:[-*]|\\d+\\.)\\s+\\*\\*[^*\\n]{3,80}\\*\\*/gm) || []).length;
  return boldChoices >= 2;
}

function unescapeJsLiteral(raw, quote) {
  if (quote === '"') {
    try {
      return JSON.parse('"' + raw + '"');
    } catch {
      return raw.replace(/\\\\n/g, '\\n').replace(/\\\\t/g, '\\t').replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, '\\\\');
    }
  }
  return raw.replace(/\\\\n/g, '\\n').replace(/\\\\t/g, '\\t').replace(/\\\\'/g, "'").replace(/\\\\\\\\/g, '\\\\');
}

function extractBalancedCallBody(code, openParenIdx) {
  let depth = 1;
  let quote = null;
  let i = openParenIdx + 1;
  const maxScan = Math.min(code.length, openParenIdx + 262144);
  while (i < maxScan && depth > 0) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\\\' && i + 1 < maxScan) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '\`') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    i += 1;
  }
  return code.slice(openParenIdx + 1, depth === 0 ? i - 1 : i);
}

function inspectCodexExecScript(code, cwd, seenNames, deliverableNames, outputMeta) {
  let published = false;
  let askedDecision = false;
  if (typeof code !== 'string' || !code.trim()) {
    return { published, askedDecision };
  }
  const outText = outputMeta?.outText || '';
  const mcpFailed = Boolean(outputMeta?.mcpFailed);
  const shellFailed = Boolean(outputMeta?.shellFailed);
  const outputIndicatesRuntimeError =
    /(?:\\b[A-Za-z]*Error\\b|\\b(?:Exception|rejected|failed|UnhandledPromiseRejection)\\b)/i.test(outText) &&
    !/"document"\\s*:|"doc_|"decision"\\s*:|"dec_/i.test(outText);

  // Detect tools.mcp__pharos__publish_document(...) with balanced paren scanning (handles ')' in titles & long HTML)
  const pubStartRe = /tools\\s*\\.\\s*(?:mcp__pharos__publish_document|publish_document)\\s*\\(/g;
  let m;
  while ((m = pubStartRe.exec(code)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const callBody = extractBalancedCallBody(code, openIdx);
    const isPrepareOnly =
      /prepareHtmlUpload/.test(callBody) && !/\\b(?:html|htmlUploadId)\\s*:/.test(callBody);
    if (!isPrepareOnly && !mcpFailed && !outputIndicatesRuntimeError) {
      published = true;
    }
  }
  if (
    /tools\\s*\\.\\s*(?:mcp__pharos__ask_decision|ask_decision)\\s*\\(/.test(code) &&
    !mcpFailed &&
    !outputIndicatesRuntimeError
  ) {
    askedDecision = true;
  }

  // Collect local deliverables unless the shell/write step itself failed or was blocked
  if (!shellFailed) {
    const cmdLitRe = /\\b(?:cmd|command)\\s*:\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)'|\`((?:[^\`\\\\]|\\\\.)*)\`)/g;
    while ((m = cmdLitRe.exec(code)) !== null) {
      const cmdStr =
        m[1] !== undefined
          ? unescapeJsLiteral(m[1], '"')
          : m[2] !== undefined
            ? unescapeJsLiteral(m[2], "'")
            : m[3] || '';
      for (const p of extractShellWriteTargets(cmdStr)) {
        const match = classifyDeliverable(p, undefined, { cwd, allowExistingFile: false });
        if (match && !seenNames.has(match.name)) {
          seenNames.add(match.name);
          deliverableNames.push(match.name);
        }
      }
    }
    if (code.includes('*** Add File:')) {
      for (const p of extractPatchAddedPaths(code.replace(/\\\\n/g, '\\n'))) {
        const match = classifyDeliverable(p, undefined, { cwd, allowExistingFile: false });
        if (match && !seenNames.has(match.name)) {
          seenNames.add(match.name);
          deliverableNames.push(match.name);
        }
      }
    }
  }
  return { published, askedDecision };
}

function collectDeliverablesFromTool(name, rawArgs, cwd, seenNames, deliverableNames) {
  const args = unwrapArgObject(rawArgs) || {};
  const candidates = [];
  if (name === 'write_file' || name === 'Write') {
    const p = unwrapArgString(args.Path || args.file_path || args.path);
    const meta = unwrapArgObject(args.ArtifactMetadata);
    const userFacingArtifact =
      meta && typeof meta.UserFacing === 'boolean' ? meta.UserFacing : undefined;
    if (p) candidates.push({ path: p, userFacingArtifact });
  } else if (name === 'apply_patch') {
    const patchText =
      (typeof rawArgs === 'string' && rawArgs.includes('*** Begin Patch') ? rawArgs : '') ||
      (typeof args.command === 'string' && args.command) ||
      (typeof args.input === 'string' && args.input) ||
      (typeof args.patch === 'string' && args.patch) ||
      '';
    for (const p of extractPatchAddedPaths(patchText)) {
      candidates.push({ path: p, userFacingArtifact: undefined });
    }
  } else if (
    name === 'run_command' ||
    name === 'Bash' ||
    name === 'exec_command' ||
    name === 'shell_command'
  ) {
    const cmd = unwrapArgString(args.CommandLine || args.cmd || args.command);
    for (const p of extractShellWriteTargets(cmd)) {
      candidates.push({ path: p, userFacingArtifact: undefined });
    }
  }
  for (const c of candidates) {
    const match = classifyDeliverable(c.path, c.userFacingArtifact, {
      cwd,
      allowExistingFile: false,
    });
    if (match && !seenNames.has(match.name)) {
      seenNames.add(match.name);
      deliverableNames.push(match.name);
    }
  }
}

function classifyCodexToolOutput(payload) {
  if (!payload || typeof payload !== 'object') {
    return { failed: false, shellFailed: false, mcpFailed: false, outText: '' };
  }
  const outText =
    typeof payload.output === 'string'
      ? payload.output
      : extractTextParts(payload.output);
  const shellFailed =
    /\\bexit(?:ed\\s+with)?[\\s_-]*code\\s*[:=]?\\s*(?!0\\b)\\d+|"exit_code"\\s*:\\s*(?!0\\b)\\d+|aborted before dispatch|\\[Pharos\\] Blocked local|permissionDecision|command failed/i.test(
      outText,
    );
  const mcpFailed =
    payload.is_error === true ||
    payload.status === 'error' ||
    payload.status === 'failed' ||
    /"isError"\\s*:\\s*true|MCP error|HTTP\\s+[45]\\d\\d/i.test(outText);
  return { failed: shellFailed || mcpFailed, shellFailed, mcpFailed, outText };
}

function inspectTurnFromEntries(entries, cwd) {
  let lastUserIdx = -1;
  let lastUserText = '';
  const recentPrompts = [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const txt = extractHumanUserText(entries[i]);
    if (txt) {
      if (lastUserIdx === -1) {
        lastUserIdx = i;
        lastUserText = txt;
      }
      recentPrompts.push(txt);
      if (recentPrompts.length >= 2) break;
    }
  }
  if (lastUserIdx === -1) return null;

  const turnEntries = entries.slice(lastUserIdx + 1);
  let publishedToPharos = false;
  let askedDecision = false;
  let askedInteractive = false;
  const deliverableNames = [];
  const seenNames = new Set();
  let finalChatText = '';

  // Map tool_use_id / call_id -> output classification across Claude and Codex tool results
  const failedToolIds = new Set();
  const codexOutputById = new Map();
  for (const entry of turnEntries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'user' && Array.isArray(entry.message?.content)) {
      for (const part of entry.message.content) {
        if (part?.type === 'tool_result' && part.tool_use_id) {
          const txt = extractTextParts(part.content);
          if (
            part.is_error === true ||
            /"isError"\\s*:\\s*true|\\[Pharos\\] Blocked local/i.test(txt)
          ) {
            failedToolIds.add(part.tool_use_id);
          }
        }
      }
    }
    if (
      entry.type === 'response_item' &&
      (entry.payload?.type === 'function_call_output' ||
        entry.payload?.type === 'custom_tool_call_output') &&
      entry.payload.call_id
    ) {
      const meta = classifyCodexToolOutput(entry.payload);
      codexOutputById.set(entry.payload.call_id, meta);
      if (meta.failed) {
        failedToolIds.add(entry.payload.call_id);
      }
    }
  }

  for (let i = 0; i < turnEntries.length; i += 1) {
    const entry = turnEntries[i];
    if (!entry || typeof entry !== 'object') continue;

    // Format 1: Antigravity PLANNER_RESPONSE
    if (entry.type === 'PLANNER_RESPONSE') {
      if (typeof entry.content === 'string' && entry.content.trim()) {
        finalChatText = entry.content;
      }
      const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      for (let t = 0; t < toolCalls.length; t += 1) {
        const tc = toolCalls[t];
        const name = typeof tc?.name === 'string' ? tc.name : '';
        const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
        const resEntry = turnEntries[i + 1 + t];
        const resStatus = typeof resEntry?.status === 'string' ? resEntry.status.toUpperCase() : '';
        const resContent = typeof resEntry?.content === 'string' ? resEntry.content : '';
        const failed =
          resStatus === 'ERROR' ||
          resStatus === 'CANCELED' ||
          /Encountered error in tool execution|"isError"\\s*:\\s*true|\\[Pharos\\] Blocked local/i.test(
            resContent,
          );
        if (isActualPharosPublishCall(name, args)) {
          if (!failed) publishedToPharos = true;
          continue;
        }
        if (isPharosAskDecisionCall(name, args)) {
          if (!failed) askedDecision = true;
          continue;
        }
        if (isInteractiveAskTool(name)) {
          askedInteractive = true;
          continue;
        }
        if (!failed) {
          collectDeliverablesFromTool(name, args, cwd, seenNames, deliverableNames);
        }
      }
      continue;
    }

    // Format 2: Claude Code assistant message
    if (entry.type === 'assistant' && entry.message) {
      const txt = extractTextParts(entry.message.content);
      if (txt.trim()) finalChatText = txt;
      const parts = Array.isArray(entry.message.content) ? entry.message.content : [];
      for (const part of parts) {
        if (part?.type !== 'tool_use') continue;
        const name = typeof part.name === 'string' ? part.name : '';
        const failed = Boolean(part.id && failedToolIds.has(part.id));
        if (isActualPharosPublishCall(name, part.input)) {
          if (!failed) publishedToPharos = true;
          continue;
        }
        if (isPharosAskDecisionCall(name, part.input)) {
          if (!failed) askedDecision = true;
          continue;
        }
        if (isInteractiveAskTool(name)) {
          askedInteractive = true;
          continue;
        }
        if (!failed) {
          collectDeliverablesFromTool(name, part.input, cwd, seenNames, deliverableNames);
        }
      }
      continue;
    }

    // Format 3: Codex CLI response_item & event_msg (including modern custom_tool_call exec JS runner)
    if (entry.type === 'response_item' && entry.payload) {
      const p = entry.payload;
      if (p.type === 'message' && p.role === 'assistant') {
        const txt = extractTextParts(p.content);
        if (txt.trim()) finalChatText = txt;
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const name = typeof p.name === 'string' ? p.name : '';
        const rawArgs = p.arguments ?? p.input ?? {};
        const outputMeta = p.call_id ? codexOutputById.get(p.call_id) : undefined;
        const failed = Boolean(p.call_id && failedToolIds.has(p.call_id));
        if (name === 'exec' && typeof rawArgs === 'string') {
          const execRes = inspectCodexExecScript(rawArgs, cwd, seenNames, deliverableNames, outputMeta);
          if (execRes.published) publishedToPharos = true;
          if (execRes.askedDecision) askedDecision = true;
        } else if (isActualPharosPublishCall(name, rawArgs)) {
          if (!failed) publishedToPharos = true;
        } else if (isPharosAskDecisionCall(name, rawArgs)) {
          if (!failed) askedDecision = true;
        } else if (isInteractiveAskTool(name)) {
          askedInteractive = true;
        } else if (!failed) {
          collectDeliverablesFromTool(name, rawArgs, cwd, seenNames, deliverableNames);
        }
      }
      continue;
    }
    if (entry.type === 'event_msg' && entry.payload?.type === 'agent_message') {
      const txt =
        typeof entry.payload.message === 'string'
          ? entry.payload.message
          : extractTextParts(entry.payload.message);
      if (txt.trim()) finalChatText = txt;
    }
  }

  return {
    lastUserText: lastUserText.trim(),
    recentPrompts,
    publishedToPharos,
    askedDecision,
    askedInteractive,
    deliverableNames,
    finalChatText,
  };
}

const chunks = [];
let totalBytes = 0;
let truncated = false;
process.stdin.on('data', (chunk) => {
  if (truncated) return;
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  totalBytes += buf.length;
  if (totalBytes > MAX_STDIN_BYTES) {
    truncated = true;
    chunks.length = 0;
    return;
  }
  chunks.push(buf);
});

process.stdin.on('end', () => {
  try {
    if (truncated) {
      process.stdout.write('{}\\n');
      return;
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      process.stdout.write('{}\\n');
      return;
    }
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      process.stdout.write('{}\\n');
      return;
    }
    ${stopGuardPrelude}

    const transcriptPath =
      (typeof payload.transcriptPath === 'string' && payload.transcriptPath) ||
      (typeof payload.transcript_path === 'string' && payload.transcript_path) ||
      '';
    const tail = transcriptPath ? readTranscriptTail(transcriptPath) : null;
    if (!tail) {
      process.stdout.write('{}\\n');
      return;
    }
    const entries = parseJsonlTail(tail);
    const cwd =
      (typeof payload.cwd === 'string' && payload.cwd.trim()) ||
      (Array.isArray(payload.workspacePaths)
        ? payload.workspacePaths.find((p) => typeof p === 'string' && p.trim()) || ''
        : '') ||
      process.cwd();

    const turn = inspectTurnFromEntries(entries, cwd);
    if (!turn) {
      process.stdout.write('{}\\n');
      return;
    }

    const lastUserInput = ${
      format === 'antigravity'
        ? `(typeof payload.lastUserInput === 'string' ? payload.lastUserInput.trim() : '')`
        : `(
      (typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()) ||
      turn.lastUserText
    ).trim()`
    };
    if (!lastUserInput || SLASH_COMMAND_RE.test(lastUserInput) || CHAT_ONLY_OPT_OUT_RE.test(lastUserInput)) {
      process.stdout.write('{}\\n');
      return;
    }
    // Also honor opt-out from the immediately preceding turn when current reply is a short confirmation ("yes")
    if (
      lastUserInput.length < 20 &&
      turn.recentPrompts.length > 1 &&
      CHAT_ONLY_OPT_OUT_RE.test(turn.recentPrompts[1])
    ) {
      process.stdout.write('{}\\n');
      return;
    }

    const finalChatText =
      (typeof payload.last_assistant_message === 'string' && payload.last_assistant_message.trim()) ||
      turn.finalChatText;

    const allPrompts = [lastUserInput, ...turn.recentPrompts];
    const unrequestedDeliverables = turn.deliverableNames.filter(
      (n) => !promptExplicitlyNamesFile(allPrompts, n),
    );

    if (!turn.publishedToPharos) {
      if (unrequestedDeliverables.length > 0) {
        const reason =
          '[Pharos] You wrote a deliverable (' +
          unrequestedDeliverables.join(', ') +
          ') in this turn without publishing it to Pharos. Load the pharos-reporter skill, publish a calm visual brief with concrete visual proof directly to Pharos via pharos:publish_document (and attach any kept source file via pharos:attach_file), update active progress with pharos:upsert_progress if relevant, then reply concisely in chat pointing the owner to the published Pharos report title. (If Pharos MCP is unavailable or the owner asked for a local file only, reply briefly to finish.)';
        process.stdout.write(JSON.stringify({ decision: '${blockDecision}', reason }) + '\\n');
        return;
      }

      if (isChatReportDump(finalChatText, REPORT_INTENT_RE.test(lastUserInput))) {
        const reason =
          '[Pharos] Your response looks like a multi-section report, audit, plan, or analysis written directly in chat without publishing to Pharos. Load the pharos-reporter skill, publish this deliverable as a calm visual brief via pharos:publish_document with concrete visual examples (and post pharos:ask_decision if an owner choice is needed), then replace the long chat dump with a crisp 3-8 line takeaway pointing the owner to the published Pharos report title. (If Pharos MCP is unavailable or this genuinely should stay in chat, reply concisely to finish.)';
        process.stdout.write(JSON.stringify({ decision: '${blockDecision}', reason }) + '\\n');
        return;
      }
    }

    if (!turn.askedDecision && !turn.askedInteractive && isMultiOptionDecisionInChat(finalChatText)) {
      const reason =
        '[Pharos] Your response asks the owner to pick between structured options directly in chat without posting a Pharos decision card. Call pharos:ask_decision with 2-3 concrete options, trade-offs, and a recommended default (linked to any report via documentId), then reply concisely pointing the owner to the decision title in Inbox. (If Pharos MCP is unavailable, reply briefly to finish.)';
      process.stdout.write(JSON.stringify({ decision: '${blockDecision}', reason }) + '\\n');
      return;
    }

    process.stdout.write('{}\\n');
  } catch {
    process.stdout.write('{}\\n');
  }
});
`;
}
