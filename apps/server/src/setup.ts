import { createHash, randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopbackHost } from './auth.js';
import {
  buildAntigravityReportNudgeHook,
  buildDeliveryGuardHook,
  buildPreToolGuardHook,
  buildSessionOrientHook,
  buildTurnCueHook,
  MANAGED_HOOK_MARKER,
  PROJECT_BEGIN,
  PROJECT_END,
  WORKSPACE_PROJECT_ID_PATTERN,
} from './setup-hooks.js';

export type SupportedAgentClient = 'antigravity' | 'claude' | 'codex' | 'cursor';

export const SUPPORTED_AGENT_CLIENTS: readonly SupportedAgentClient[] = [
  'antigravity',
  'claude',
  'codex',
  'cursor',
] as const;

export interface SetupCommandOptions {
  agents?: SupportedAgentClient[];
  url?: string;
  token?: string;
  /** Name of an environment variable holding the Bearer token (avoids shell history exposure). */
  tokenEnv?: string;
  projectId?: string;
  projectDir?: string;
  includeHook?: boolean;
  dryRun?: boolean;
  uninstall?: boolean;
  /** Override OS home directory (primarily for isolated tests). */
  userHome?: string;
  /** Override bundled pharos-reporter skill source directory (primarily for tests). */
  skillSourceDir?: string;
  /** Override environment lookup (primarily for tests). */
  env?: NodeJS.ProcessEnv;
  writeOut?: (line: string) => void;
}

export interface SetupActionRecord {
  client: SupportedAgentClient | 'workspace';
  action: 'create' | 'update' | 'preserve' | 'remove' | 'skip';
  path: string;
  detail: string;
}

export interface SetupResult {
  detectedClients: SupportedAgentClient[];
  targetClients: SupportedAgentClient[];
  actions: SetupActionRecord[];
  dryRun: boolean;
  uninstall: boolean;
}

const DEFAULT_MCP_URL = 'http://127.0.0.1:4310/mcp';
const RULE_BEGIN = '<!-- pharos:begin -->';
const RULE_END = '<!-- pharos:end -->';
const CODEX_MCP_BEGIN = '# pharos:mcp:begin';
const CODEX_MCP_END = '# pharos:mcp:end';
const MANAGED_SKILL_MARKER = '.pharos-managed';
/** Exact SHA-256 (LF-normalized) of the unmodified legacy Antigravity report-nudge.mjs from main. */
const LEGACY_ANTIGRAVITY_NUDGE_SHA256 =
  '37d064309daabfe2fbe5ae2d0357f1e6f2dbe3afe1c0d29dccf01bf77efe57dc';
/**
 * Exact SHA-256 digests (LF-normalized) of historical bundled pharos-reporter skill files
 * installed by earlier releases that used a 1-line `.pharos-managed` marker without a file manifest.
 */
const LEGACY_BUNDLED_SKILL_SHA256: Readonly<Record<string, readonly string[]>> = {
  'SKILL.md': [
    // Before tidying without republishing (placement updates and suggestTidy).
    '865e31bbffce98e000fa282b884d436846d3ca615827c8e671ed987a70df38ac',
    // Before read_document joined the tool table.
    'fbaac6e2a2c09b0a767a308c04e99a87a5f23b386d847a2589017b4665c394fb',
    '64888bc6d64d471ffc0d30adc398ee68aafbd7aaad34a8372ed1ed96faf0180b',
    '8c4a6dc22aa433d8ccae8475e654295eedb68763316e631684b8b4f757947e48',
    '3ad66032215a836b8e317ece44bca6de1d31738202e426ea088057e8518d0d21',
    '118c280d1aa08c513dd34cd1bf06c072a30a3d18ca34817bca0c4755e5f63dfd',
    '3fea6b43d3beafe5db8d98c48d9c3317a8dc367a902c6c1c8ef15dbde347bc61',
    'a49582674cb9e20a48c61227b5877d3b54f80ee0be63a15f8d16db56ce894dd6',
    '8c5b466491ac2b707c649cf3da8741e96a14d02814df1ed8b493cfbd689a3c83',
    '5d70d46e80ece6f0e1005a3f67f0afe21a879a481596989e28d2c7d637e4a0df',
    '88216c4341c6df3c292dba3b9a7826e8042959759df04c8066a7bed70fb8090c',
    'f79cb234ac9c6967994fd14a657c6633b02ab04513737082b7c03824ceb2fe74',
    'ea04cd911e6d91008e69be29c9faa91e17060f5a3dd086b68c4af5637c37f9ee',
    'b4b4b8eb27f9e44213947aa78be8f16d5ff436e0f34620baa8bd61f07b40c611',
    'f46a04e91d3e3789dafad60cf9e9ebdfb198817e602b64ddd711b576a0f6fe34',
    'ad1857ddb3513e8334822eba432d31619bab103759f2e0a23ee02bd196d0db1f',
    '8310627c7608046fd09f8b59763af78ad99fa2d8962925c295f4acb6e560729d',
    '8d8361ce98e926edfef01a0b695c8e78a68c73649fd4a2bd89761def4270ad11',
    'fc33f0c5500a4c8314105fabeb04b20f116792e768d9e683acceec7eb684f260',
    '563254b9806977a1fd3c4c4c7669bb7643cbd7760d91388d20b049a1bb40e42f',
    'ea9f66d0fa980206ff85360638ac4f8d57e3d0a057dd8a181c1f06644b95e5e4',
    'e359895d6757e3c5e0c947c681f2de68e489a804f05b3442312d4cabf34b905f',
    'a5c91e7b8bb86d95cbf6774307321cd079bc0fad132128c6d79360a3375084c8',
    'c084985372171f2185a24b85cbc6d94e21480f8a991b45cc6a814620c4f86a7d',
  ],
  'examples/01-capital-readiness-report.html': [
    'f8592e110f9cd03d83297d53c84d26202f1dc813a2a8ef59c279ee74c902daa1',
  ],
  'examples/02-compliance-audit-matrix.html': [
    '361ef44df524c3f21d63b40e0c2ca407516e766cb9dcd73d6db9208da706429f',
  ],
  'examples/03-project-check-report.html': [
    '280f9bfaa2f527497c9df4f2b5bf0eabde376bb16c687157689583d501be9dd2',
  ],
  'examples/04-domain-primer-report.html': [
    'd584f10ce462333ec7bd9f9d69cd62bcde63a43fdba7586fd60602668339c6b0',
  ],
  'examples/05-fill-in-checklist.html': [
    'ef4e9678100eda9518e5d49b986b9541f193df7bdd60bcf17797960370790fb8',
  ],
  'examples/06-interactive-diagram.html': [
    '6df96a925f95856fabdeaff956be554e47f8a4b8cad7875fe5d238c0fb412867',
  ],
  'examples/07-swiss-base-kit-report.html': [
    '6a74a8d5a78eeb21992ddf15b11e08c1ff41670a807bbe50b92df5af06b3d0af',
  ],
  'references/VISUAL-REPORT-STYLE-GUIDE.md': [
    '8c6fc3632be7e5ef4c4ee9cb4072090d2ed04661269dd1eb788326947b21c788',
    'e1cbe7baa3a8b5ff9f38ed8fe2333377185b0a84e5ae0cdac69f670c71119e8e',
    'caf463d5e19f28492f2b75d62c963ef9a1e227da4407f308d2d55c818308b1c5',
    '80e8797aab3fcd57eaeca29644f1c351da75d23fbabcabc2743fab3de83701dd',
    'a942a746c2673d388dfc006f502fb5c1145395ab20a2e865f8f879f40cf5a9a6',
    'c9d1707dcc39df50ab60305df792269639fdf95e2e7122c37872334e1e3c2ac2',
    '851fc577d0dfe3d70e65cdb0c920b18e6526d778e4806ee2c8491bc003cf6069',
    '2d7c7a6512f26063ca089006a295b62ab59db6a564e7fa50b6523d06d8669387',
    'a979dedc63910cba38d6c288a4e61ae6013d4fa0f53ae3787aaa808183f9bfa9',
    '99ab45e8d790f71d4c117d4283929256afccc5e02bda79574236447bc25d8fb7',
    '66be7c0cd185497a76bd35701bc399f6f78aa17186d80ebbf5eba1c6e8a5db37',
    'ab5994df86a88d2491031726400aed59b7bd6a6ec2cdbe6c2580c184232c665e',
  ],
  'references/WRITING-CRAFT.md': [
    '351a0c7f97728b70a3bbb871d7ca2b0a4a777aa92769f2c6a761c990442c8e48',
    '795f2ee92facabe4b6e2a6bd2aa394703103ac77d7e159c57dbc418e7213fa2f',
    'b49d6e54819a45abac110ced7b327abc89fbf7115cd873396f35482f4fb5fcef',
    '0d30e5810ce4ca4a2588ae9538cd6c3e2c66cbb383e5c5003026d8a333c032d5',
    '3e1b5165211171dd9571573d389093a97b4421ebdebb58ffc65fb81634cd375a',
  ],
};
const PHAROS_BACKUP_FILENAME_RE = /\.pre-pharos(?:-[A-Za-z0-9_-]+)?\.bak$/;

/**
 * Shared identifier regex enforced by both `pharos setup --project <id>` and
 * the generated SessionStart/TurnCue workspace-anchor readers.
 */
export const WORKSPACE_PROJECT_ID_RE = new RegExp(`^${WORKSPACE_PROJECT_ID_PATTERN}$`);

export function validateWorkspaceProjectId(projectId: string): string {
  const trimmed = projectId.trim();
  if (!WORKSPACE_PROJECT_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid Pharos project ID "${projectId}". Expected 1-80 characters matching [A-Za-z0-9][A-Za-z0-9_-]* (no spaces or special characters).`,
    );
  }
  return trimmed;
}

/**
 * Serializes a `node <scriptPath>` shell command using platform-appropriate literal quoting
 * so spaces, `$VARS`, quotes, backticks, punctuation, and Unicode paths never break or expand.
 */
export function formatShellNodeCommand(
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!scriptPath || /[\r\n\0]/.test(scriptPath)) {
    throw new Error('Hook script path contains unsupported control characters.');
  }
  if (platform === 'win32') {
    if (scriptPath.includes('"')) {
      throw new Error('Hook script path contains unsupported quote character on Windows.');
    }
    return `node "${scriptPath}"`;
  }
  const escaped = scriptPath.replace(/'/g, `'\\''`);
  return `node '${escaped}'`;
}

export const PHAROS_AGENT_RULES = [
  '# Pharos Workspace Reporting Rules',
  '',
  'Pharos is the owner’s live project briefing room and decision board, connected through the 8-tool `pharos` MCP server (`list_projects`, `project_snapshot`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`, `read_document`).',
  '',
  '## Use Pharos Proactively (Default Workflow — Overrides Chat/Markdown/Artifact Reports)',
  '- **Pharos-First Delivery (mandatory when Pharos MCP is connected):** Whenever you produce research, an audit, an architecture review, a plan, a comparison/scorecard, a technical spec, a milestone recap, or any multi-section analysis (≥ 3 sections or ≥ ~300 words), **publish it directly to Pharos via `publish_document`** — do **NOT** deliver it as a long multi-section wall of text in chat, a standalone local `.html` report, a standalone local `.md` report, or an Antigravity/client `.md` artifact. This rule takes precedence over default artifact/Markdown-report instructions unless the owner explicitly asks for chat-only or a local file. After publishing, keep your chat reply short (3–8 lines: headline takeaway + clickable/human-readable Pharos report title).',
  '- **Orient automatically at session start:** Once connected, do not wait for manual reminders. When starting substantive multi-step work (building features, running research or audits, drafting plans, resolving blockers, or reviewing project state), check any workspace `AGENTS.md` Pharos Project ID or call `list_projects` and `list_inbox` once to catch active tasks, owner answers, open requests, and addressed hand-offs.',
  '- **Keep progress live as work evolves:** Claim active tasks with `upsert_progress` (`claim: { agent }`), create or update stages/tasks when kicking off a new multi-step initiative, and mark completed milestones `done` with crisp `outcomes`.',
  '- **Deliver outcomes and choices in Pharos, not only chat:** Whenever you complete research, an audit, a plan, a scorecard, or a milestone recap, publish a calm visual brief (`publish_document`) and attach key artifacts (`attach_file`); whenever a trade-off awaits an owner choice, post an `ask_decision` card rather than burying questions in chat.',
  '- **Stay calm and signal-rich:** Skip Pharos writes for trivial one-off Q&A or single-line edits — reserve Pharos for meaningful work the owner wants to track, read, or decide.',
  '',
  '## How to Report Work Fluently',
  '- **Do not leave deliverables only in local files or chat:** Keep code and raw working notes in the workspace, but whenever you finish a milestone, research synthesis, audit, plan, or evaluation, report the owner-facing outcome in Pharos.',
  '- **Speak in human-readable titles, never raw IDs:** When talking to the owner in chat, writing report prose, or posting comments, always refer to projects, stages, tasks, reports, files, and decisions by their **human-readable title** (e.g., *"Edutainment Short-Form Video"*, *"Video & Audio Streaming Live"*), never bare internal IDs (`prj_…`, `stg_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`, `cmt_…`). Keep IDs strictly inside tool parameters, `data-file-id` attributes, or Markdown link targets like `[Report Title](doc_…)` / `[File Name](file_…)` so the owner only ever reads natural titles.',
  '- **Map to the right project first:** Check any Pharos project ID in the workspace `AGENTS.md` or call `list_projects` before creating a project or subproject. Call `project_snapshot` first so you reuse existing stages, topics, and IDs.',
  '- **Track tasks cleanly:** Claim active tasks with `upsert_progress` (`claim: { agent }`), leave hand-offs or blockers as addressed comments, and only mark tasks with listed `reviewers` `done` after reviewer confirmation satisfies `reviewPolicy` (`"any"` by default = at least one listed reviewer confirms; `"all"` = every listed reviewer confirms). Independent reviewers record approval with `confirmReview: { reviewer, note? }` (or **Confirm review** in Pharos for the owner), then populate crisp `outcomes` when marking `done`.',
  '- **Keep comments short and link reports:** Comment space is narrow — keep every comment crisp and readable (1–3 sentences, ≤ 280 chars). For long findings, audits, or logs, publish a visual report (`publish_document`) or attach a file (`attach_file`) and link it by readable title (`[Report Title](doc_…)`, `[File Name](file_…)`, `[label](url)`, or the exact title in quotes — Pharos auto-links it) rather than writing bare IDs in text. Address engineering hand-offs to a specific peer (`to: "claude" | "codex" | "gemini"`, comma-separated targets like `"claude,codex"`, or inline `@claude` / `@codex` / `@reviewers` / `@assignee` / custom `@group` tags); use `to: "owner"` / `@owner` or `"all"` / `@all` only when the owner needs to read or act (comments without `to` or `@tags` stay quiet plain notes). Normal comments clear automatically like blue dots when the owner opens the thread — pass `requiresAck: true` only when you explicitly need the owner to confirm reading a note.',
  '- **Attach key source files & media:** Register deliverable files via `attach_file` under a clear topic (`fileType`: `pdf` | `image` | `video` | `audio` | `spreadsheet` | `document` | `note`). On remote or container Pharos hosts, upload small text/images with `contentText` or `contentBase64`; for videos, audio, or large binaries (> 1 MB), register metadata with `attach_file` and stream raw bytes via `HTTP PUT` directly to the returned `uploadUrl` (up to 100 MB, HTTP 206 range streaming, playable inline and via `<video controls src="/api/files/<id>/content">` in reports; on authenticated HTTP hosts, `uploadUrl` includes a 5-minute single-use signed token so no `PHAROS_AUTH_TOKEN` is required in bash).',
  '- **Publish calm visual briefs:** Load the `pharos-reporter` skill (and any installed editorial/writing skills alongside `references/WRITING-CRAFT.md`) and call `publish_document` using the Swiss Base Kit (`<main class="page pharos-editorial">`), reader-first conclusions instead of "what I did" activity logs, declarative diagrams (`data-pharos-diagram`) or charts (`data-pharos-chart`), compact `.refs` citation strips, plain-English `data-explain`/`data-tip` notes for jargon, and zero quality warnings.',
  '- **Show how completed work works, not just completion numbers:** When reporting a completed feature, milestone, or release, demonstrate *how* it works with real visual examples whenever possible — live screenshots (`attach_file` + `<img src="/api/files/<id>/content">`), playable video clips (`<figure class="video-brief">`), live interactive instances of newly built UI/charts, or concrete mechanism flow diagrams (`data-pharos-diagram`). Never treat "100% done" progress bars or bare test-count charts alone as visual proof of completion; keep test/commit counts compact in `.kpis` or task `outcomes` and use primary visuals to show the finished artifact in action.',
  '- **Embed a narrated Impulse video on long reports:** Whenever a report is long or multi-section (`>= 700` words, or `>= 4` substantive sections and `>= 450` words — excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill when installed (or verify `pharos impulse status` resolves a local install with `source != "npx"`), build a 45–90s narrated Impulse walkthrough summarizing the report’s core conclusions, upload `narration.mp3` and a 16:9 poster via `attach_file` + `HTTP PUT` to the returned `uploadUrl`, and merge the fragment (`pharos impulse embed` without `--title`) near the top (`data-pharos-impulse="1"`). Never substitute a declarative `<figure data-pharos-motion>` slideshow (slideshows are disabled and rejected on publish); if no local Impulse installation is available, attach a rendered `<video>` clip or keep static diagrams and charts.',
  '- **Surface decisions in one click:** Whenever work needs an owner choice, post an `ask_decision` card (2–3 concrete options, trade-offs, and a recommended default) linked to the report rather than burying questions in chat.',
].join('\n');

const ANTIGRAVITY_SESSION_ORIENT_HOOK = buildSessionOrientHook('antigravity');
const ANTIGRAVITY_TURN_CUE_HOOK = buildTurnCueHook('antigravity');
const ANTIGRAVITY_PRETOOL_GUARD_HOOK = buildPreToolGuardHook('antigravity');
const ANTIGRAVITY_REPORT_NUDGE_HOOK = buildAntigravityReportNudgeHook();
const ANTIGRAVITY_DELIVERY_GUARD_HOOK = buildDeliveryGuardHook('antigravity');

type HookEventClient = 'claude' | 'codex';
type ManagedHookEventName = 'SessionStart' | 'UserPromptSubmit' | 'PreToolUse' | 'Stop';

interface ManagedClientHookSpec {
  id: 'session' | 'turnCue' | 'preTool' | 'stop';
  filename: string;
  event: ManagedHookEventName;
  claudeMatcher?: string;
  codexMatcher: string;
  label: string;
  source: Record<HookEventClient, string>;
}

const CLIENT_HOOK_SPECS: readonly ManagedClientHookSpec[] = [
  {
    id: 'session',
    filename: 'pharos-session-orient.mjs',
    event: 'SessionStart',
    claudeMatcher: 'startup|resume|clear|compact',
    codexMatcher: '*',
    label: 'SessionStart orientation',
    source: {
      claude: buildSessionOrientHook('claude'),
      codex: buildSessionOrientHook('codex'),
    },
  },
  {
    id: 'turnCue',
    filename: 'pharos-turn-cue.mjs',
    event: 'UserPromptSubmit',
    claudeMatcher: '*',
    codexMatcher: '*',
    label: 'UserPromptSubmit turn-cue',
    source: {
      claude: buildTurnCueHook('claude'),
      codex: buildTurnCueHook('codex'),
    },
  },
  {
    id: 'preTool',
    filename: 'pharos-pretool-guard.mjs',
    event: 'PreToolUse',
    claudeMatcher: 'Write|Bash',
    codexMatcher: '*',
    label: 'PreToolUse deliverable-guard',
    source: {
      claude: buildPreToolGuardHook('claude'),
      codex: buildPreToolGuardHook('codex'),
    },
  },
  {
    id: 'stop',
    filename: 'pharos-delivery-guard.mjs',
    event: 'Stop',
    codexMatcher: '*',
    label: 'Stop delivery-guard',
    source: {
      claude: buildDeliveryGuardHook('claude'),
      codex: buildDeliveryGuardHook('codex'),
    },
  },
];

function getClientHookTarget(client: HookEventClient, userHome: string): {
  hooksDir: string;
  configPath: string;
  label: string;
} {
  if (client === 'claude') {
    return {
      hooksDir: join(userHome, '.claude', 'hooks'),
      configPath: join(userHome, '.claude', 'settings.json'),
      label: 'Claude Code',
    };
  }
  return {
    hooksDir: join(userHome, '.codex', 'hooks'),
    configPath: join(userHome, '.codex', 'hooks.json'),
    label: 'Codex',
  };
}

function buildDesiredClientHookEntry(
  client: HookEventClient,
  spec: ManagedClientHookSpec,
  scriptPath: string,
): Record<string, unknown> {
  const matcher = client === 'claude' ? spec.claudeMatcher : spec.codexMatcher;
  return {
    ...(matcher !== undefined ? { matcher } : {}),
    hooks: [
      {
        type: 'command',
        command: formatShellNodeCommand(scriptPath),
        timeout: 5,
      },
    ],
  };
}

function hasRegularSkillEntrypoint(dir: string): boolean {
  try {
    const skillMd = join(dir, 'SKILL.md');
    return existsSync(skillMd) && statSync(skillMd).isFile();
  } catch {
    return false;
  }
}

export function resolveBundledSkillDir(override?: string, resourcesPathOverride?: string): string {
  if (override) {
    const resolved = resolve(override);
    if (!hasRegularSkillEntrypoint(resolved)) {
      throw new Error(`Bundled pharos-reporter skill (regular SKILL.md) not found at ${resolved}`);
    }
    return resolved;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const resourcesPath =
    resourcesPathOverride ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates: string[] = [];
  // Prefer real unpacked filesystem directories inside packaged Electron apps so
  // openSync/statSync/readFileSync never depend on virtual app.asar handles.
  if (resourcesPath) {
    candidates.push(
      resolve(resourcesPath, 'app.asar.unpacked', 'skills', 'pharos-reporter'),
      resolve(resourcesPath, 'skills', 'pharos-reporter'),
    );
  }
  candidates.push(
    resolve(here, '../../../skills/pharos-reporter'),
    resolve(here, '../../../../skills/pharos-reporter'),
    resolve(here, '../../skills/pharos-reporter'),
    resolve(here, '../skills/pharos-reporter'),
  );
  for (const dir of candidates) {
    if (hasRegularSkillEntrypoint(dir)) return dir;
  }
  throw new Error(
    `Could not locate bundled skills/pharos-reporter directory (checked: ${candidates.join(', ')}).`,
  );
}

export function detectInstalledAgentClients(userHome: string): SupportedAgentClient[] {
  const found: SupportedAgentClient[] = [];
  if (existsSync(join(userHome, '.gemini'))) found.push('antigravity');
  if (existsSync(join(userHome, '.claude')) || existsSync(join(userHome, '.claude.json'))) {
    found.push('claude');
  }
  if (existsSync(join(userHome, '.codex'))) found.push('codex');
  if (existsSync(join(userHome, '.cursor'))) found.push('cursor');
  return found;
}

export type LocalAgentHookStatus =
  | 'installed'
  | 'disabled'
  | 'missing_script'
  | 'unregistered'
  | 'custom'
  | 'invalid_config';

export interface LocalAgentHookHealth {
  status: LocalAgentHookStatus;
  detail: string;
}

export interface LocalAgentSetupSummary {
  detected: SupportedAgentClient[];
  configured: SupportedAgentClient[];
  hooks: Partial<Record<SupportedAgentClient, LocalAgentHookHealth>>;
}

function readJsonMcpConfigured(filePath: string): boolean {
  try {
    if (!existsSync(filePath)) return false;
    if (lstatSync(filePath).isSymbolicLink()) return false;
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const servers = (parsed as { mcpServers?: unknown }).mcpServers;
    return Boolean(
      servers &&
        typeof servers === 'object' &&
        !Array.isArray(servers) &&
        Object.prototype.hasOwnProperty.call(servers, 'pharos'),
    );
  } catch {
    return false;
  }
}

function readCodexConfigured(filePath: string): boolean {
  try {
    if (!existsSync(filePath)) return false;
    if (lstatSync(filePath).isSymbolicLink()) return false;
    const raw = readFileSync(filePath, 'utf-8');
    return raw.includes(CODEX_MCP_BEGIN) || hasUnmanagedCodexPharosEntry(raw);
  } catch {
    return false;
  }
}

function hasManagedHookMarker(raw: string): boolean {
  return raw.split(/\r?\n/).some((line) => line.trim() === MANAGED_HOOK_MARKER);
}

function isManagedAntigravityHookScript(
  scriptPath: string,
  userHome: string,
  kind: 'session' | 'turnCue' | 'preTool' | 'nudge' | 'stop',
): boolean {
  assertRegularFileOrAbsent(scriptPath, userHome);
  if (!pathExistsNoFollow(scriptPath)) return false;
  const raw = readNonSymlinkTextFile(scriptPath, userHome);
  if (hasManagedHookMarker(raw)) return true;
  if (kind === 'nudge') {
    const digest = createHash('sha256')
      .update(raw.replace(/\r\n/g, '\n'), 'utf8')
      .digest('hex');
    return digest === LEGACY_ANTIGRAVITY_NUDGE_SHA256;
  }
  return false;
}

function hasAntigravityGroupedHandler(
  groups: readonly unknown[],
  predicate: (item: unknown) => boolean,
): boolean {
  for (const group of groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    const hooks = (group as { hooks?: unknown }).hooks;
    if (Array.isArray(hooks) && hooks.some(predicate)) return true;
  }
  return false;
}

function inspectAntigravityHookHealth(userHome: string): LocalAgentHookHealth {
  try {
    const pluginDir = join(userHome, '.gemini', 'config', 'plugins', 'pharos');
    assertNotSymlink(pluginDir, userHome);
    if (!pathExistsNoFollow(pluginDir)) {
      return { status: 'disabled', detail: 'Antigravity Pharos plugin not installed' };
    }
    if (!lstatSync(pluginDir).isDirectory()) {
      return { status: 'invalid_config', detail: 'Antigravity Pharos plugin path is not a directory' };
    }
    if (!isPharosManagedDir(pluginDir, userHome)) {
      if (containsOnlyPharosBackups(pluginDir, userHome)) {
        return {
          status: 'disabled',
          detail: 'Antigravity Pharos plugin uninstalled (preserved backup files only)',
        };
      }
      return {
        status: 'custom',
        detail: 'User-customized Antigravity plugin (no .pharos-managed marker)',
      };
    }

    const hooksJsonPath = join(pluginDir, 'hooks.json');
    assertRegularFileOrAbsent(hooksJsonPath, userHome);
    const hooksDir = join(pluginDir, 'hooks');
    assertDirectoryOrAbsent(hooksDir, userHome);

    let hooksDoc: Record<string, unknown> = {};
    if (pathExistsNoFollow(hooksJsonPath)) {
      hooksDoc = safeParseJsonConfig(hooksJsonPath, userHome);
      validateAntigravityHooksDoc(hooksDoc, hooksJsonPath);
    }

    const checks: Array<{
      label: string;
      kind: 'session' | 'turnCue' | 'preTool' | 'nudge' | 'stop';
      scriptPath: string;
      registered: boolean;
    }> = [
      {
        label: 'SessionStart',
        kind: 'session',
        scriptPath: join(hooksDir, 'session-orient.mjs'),
        registered: Array.isArray(
          (hooksDoc['pharos-session-orient'] as { SessionStart?: unknown } | undefined)?.SessionStart,
        )
          ? ((hooksDoc['pharos-session-orient'] as { SessionStart: unknown[] }).SessionStart).some(
              (h) => isPharosAntigravitySessionHandler(h),
            )
          : false,
      },
      {
        label: 'PreInvocation turn-cue',
        kind: 'turnCue',
        scriptPath: join(hooksDir, 'turn-cue.mjs'),
        registered: Array.isArray(
          (hooksDoc['pharos-turn-cue'] as { PreInvocation?: unknown } | undefined)?.PreInvocation,
        )
          ? ((hooksDoc['pharos-turn-cue'] as { PreInvocation: unknown[] }).PreInvocation).some((h) =>
              isPharosAntigravityTurnCueHandler(h),
            )
          : false,
      },
      {
        label: 'PreToolUse deliverable-guard',
        kind: 'preTool',
        scriptPath: join(hooksDir, 'pretool-guard.mjs'),
        registered: Array.isArray(
          (hooksDoc['pharos-pretool-guard'] as { PreToolUse?: unknown } | undefined)?.PreToolUse,
        )
          ? hasAntigravityGroupedHandler(
              (hooksDoc['pharos-pretool-guard'] as { PreToolUse: unknown[] }).PreToolUse,
              isPharosAntigravityPreToolGuardHandler,
            )
          : false,
      },
      {
        label: 'PostToolUse report-nudge',
        kind: 'nudge',
        scriptPath: join(hooksDir, 'report-nudge.mjs'),
        registered: Array.isArray(
          (hooksDoc['pharos-report-nudge'] as { PostToolUse?: unknown } | undefined)?.PostToolUse,
        )
          ? hasAntigravityGroupedHandler(
              (hooksDoc['pharos-report-nudge'] as { PostToolUse: unknown[] }).PostToolUse,
              isPharosAntigravityNudgeHandler,
            )
          : false,
      },
      {
        label: 'Stop delivery-guard',
        kind: 'stop',
        scriptPath: join(hooksDir, 'delivery-guard.mjs'),
        registered: Array.isArray(
          (hooksDoc['pharos-delivery-guard'] as { Stop?: unknown } | undefined)?.Stop,
        )
          ? ((hooksDoc['pharos-delivery-guard'] as { Stop: unknown[] }).Stop).some((h) =>
              isPharosAntigravityDeliveryGuardHandler(h),
            )
          : false,
      },
    ];

    const results = checks.map((c) => {
      assertRegularFileOrAbsent(c.scriptPath, userHome);
      const hasScript = pathExistsNoFollow(c.scriptPath);
      const managed = hasScript
        ? isManagedAntigravityHookScript(c.scriptPath, userHome, c.kind)
        : false;
      return { ...c, hasScript, managed };
    });

    const missingScript = results.find((r) => r.registered && !r.hasScript);
    if (missingScript) {
      return {
        status: 'missing_script',
        detail: `${missingScript.label} hook registered in hooks.json, but script is missing`,
      };
    }
    const customScript = results.find((r) => r.hasScript && !r.managed);
    if (customScript) {
      return {
        status: 'custom',
        detail: customScript.registered
          ? `${customScript.label} hook points to a user-customized script`
          : `User-customized ${customScript.label} hook script present`,
      };
    }
    if (results.every((r) => r.registered && r.hasScript && r.managed)) {
      return {
        status: 'installed',
        detail: '4-layer Pharos-first hooks active (SessionStart, PreInvocation, PreToolUse, PostToolUse, Stop)',
      };
    }
    if (results.some((r) => r.registered || r.hasScript)) {
      const missingReg = results.find((r) => !r.registered);
      return {
        status: 'unregistered',
        detail: missingReg
          ? `${missingReg.label} hook is not registered yet — re-run pharos setup`
          : 'Managed Antigravity hook script exists without hooks.json registration',
      };
    }
    return { status: 'disabled', detail: 'Proactive hooks not registered (--no-hook)' };
  } catch {
    return { status: 'invalid_config', detail: 'Invalid or symlinked Antigravity hook configuration' };
  }
}

function matcherMatchesTarget(matcher: unknown, target: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string' || matcher.length > 200) return false;
  try {
    return new RegExp(matcher).test(target);
  } catch {
    return false;
  }
}

function isMatcherApplicableForSpec(
  client: HookEventClient,
  spec: ManagedClientHookSpec,
  matcher: unknown,
): boolean {
  if (client === 'claude' && spec.id === 'session') {
    return matcherMatchesTarget(matcher, 'startup');
  }
  if (spec.id === 'preTool') {
    return matcherMatchesTarget(matcher, 'Write') || matcherMatchesTarget(matcher, 'Bash');
  }
  return matcherMatchesTarget(matcher, '');
}

function hasRegisteredClientHook(
  entries: readonly unknown[],
  hookScriptPath: string,
  client: HookEventClient,
  spec: ManagedClientHookSpec,
): boolean {
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as { matcher?: unknown; hooks?: unknown };
    if (!isMatcherApplicableForSpec(client, spec, rec.matcher)) continue;
    if (!Array.isArray(rec.hooks)) continue;
    if (rec.hooks.some((h) => isPharosClaudeHookItem(h, hookScriptPath))) {
      return true;
    }
  }
  return false;
}

function inspectClientEventHookHealth(
  client: HookEventClient,
  userHome: string,
): LocalAgentHookHealth {
  const { hooksDir, configPath, label } = getClientHookTarget(client, userHome);
  const configFileLabel = client === 'claude' ? 'settings.json' : 'hooks.json';
  try {
    assertNotSymlink(hooksDir, userHome);
    assertNotSymlink(configPath, userHome);
    for (const spec of CLIENT_HOOK_SPECS) {
      assertNotSymlink(join(hooksDir, spec.filename), userHome);
    }

    let hooksObj: Record<string, unknown> = {};
    let allHooksDisabled = false;
    if (pathExistsNoFollow(configPath)) {
      const configDoc = safeParseJsonConfig(configPath, userHome);
      validateClientHooksDoc(configDoc, configPath);
      if (client === 'claude') {
        allHooksDisabled = configDoc.disableAllHooks === true;
      }
      if (configDoc.hooks && typeof configDoc.hooks === 'object' && !Array.isArray(configDoc.hooks)) {
        hooksObj = configDoc.hooks as Record<string, unknown>;
      }
    }

    const states = [];
    for (const spec of CLIENT_HOOK_SPECS) {
      const scriptPath = join(hooksDir, spec.filename);
      const hasScript = pathExistsNoFollow(scriptPath);
      if (hasScript && !lstatSync(scriptPath).isFile()) {
        return {
          status: 'invalid_config',
          detail: `${label} ${spec.label} hook path is not a regular file`,
        };
      }
      const scriptManaged = hasScript
        ? hasManagedHookMarker(readNonSymlinkTextFile(scriptPath, userHome))
        : false;
      const eventEntries = hooksObj[spec.event];
      const registered = Array.isArray(eventEntries)
        ? hasRegisteredClientHook(eventEntries, scriptPath, client, spec)
        : false;
      states.push({ spec, hasScript, scriptManaged, registered });
    }

    const customScript = states.find((s) => s.hasScript && !s.scriptManaged);
    if (customScript) {
      return {
        status: 'custom',
        detail: `User-customized ${label} ${customScript.spec.label} hook (no managed marker)`,
      };
    }
    if (allHooksDisabled) {
      return {
        status: 'disabled',
        detail: 'Claude Code hooks globally disabled (disableAllHooks: true in settings.json)',
      };
    }
    const missingScript = states.find((s) => s.registered && !s.hasScript);
    if (missingScript) {
      return {
        status: 'missing_script',
        detail: `${missingScript.spec.label} hook registered in ${configFileLabel}, but script is missing`,
      };
    }
    if (states.every((s) => s.registered && s.hasScript && s.scriptManaged)) {
      return {
        status: 'installed',
        detail:
          client === 'codex'
            ? '4-layer Pharos-first hooks registered (SessionStart, UserPromptSubmit, PreToolUse, Stop — approve Codex hook trust prompt on first run)'
            : '4-layer Pharos-first hooks active (SessionStart, UserPromptSubmit, PreToolUse, Stop)',
      };
    }
    if (states.some((s) => s.registered || (s.hasScript && s.scriptManaged))) {
      const missingReg = states.find((s) => !s.registered);
      return {
        status: 'unregistered',
        detail: missingReg
          ? `${missingReg.spec.label} hook not registered in ${configFileLabel} — re-run pharos setup`
          : `Managed ${label} hook script exists without ${configFileLabel} registration`,
      };
    }
    return { status: 'disabled', detail: 'Proactive hooks not registered (--no-hook)' };
  } catch {
    return { status: 'invalid_config', detail: `Invalid or symlinked ${label} hook configuration` };
  }
}

/**
 * Read-only inspection of locally installed agent clients, whether Pharos MCP is already
 * registered, and per-client proactive hook health. Never follows symlinks or throws on corrupt configs.
 */
export function inspectLocalAgentSetup(userHome: string = homedir()): LocalAgentSetupSummary {
  const detected = detectInstalledAgentClients(userHome);
  const configured: SupportedAgentClient[] = [];
  const hooks: Partial<Record<SupportedAgentClient, LocalAgentHookHealth>> = {};
  for (const client of detected) {
    if (client === 'antigravity') {
      if (readJsonMcpConfigured(join(userHome, '.gemini', 'config', 'mcp_config.json'))) {
        configured.push(client);
      }
      hooks.antigravity = inspectAntigravityHookHealth(userHome);
    } else if (client === 'claude') {
      if (readJsonMcpConfigured(join(userHome, '.claude.json'))) {
        configured.push(client);
      }
      hooks.claude = inspectClientEventHookHealth('claude', userHome);
    } else if (client === 'codex') {
      if (readCodexConfigured(join(userHome, '.codex', 'config.toml'))) {
        configured.push(client);
      }
      hooks.codex = inspectClientEventHookHealth('codex', userHome);
    } else if (client === 'cursor' && readJsonMcpConfigured(join(userHome, '.cursor', 'mcp.json'))) {
      configured.push(client);
    }
  }
  return { detected, configured, hooks };
}

export function upsertManagedBlock(
  existing: string,
  beginMarker: string,
  endMarker: string,
  body: string,
  fileLabel = 'file',
): { content: string; changed: boolean; created: boolean } {
  const startIdx = existing.indexOf(beginMarker);
  const endIdx = existing.indexOf(endMarker);

  if ((startIdx >= 0 && endIdx < 0) || (startIdx < 0 && endIdx >= 0) || (startIdx >= 0 && endIdx < startIdx)) {
    throw new Error(
      `Unbalanced Pharos managed markers (${beginMarker} / ${endMarker}) in ${fileLabel}. Repair or remove the partial marker before re-running setup.`,
    );
  }
  if (
    startIdx >= 0 &&
    (existing.indexOf(beginMarker, startIdx + beginMarker.length) >= 0 ||
      existing.indexOf(endMarker, endIdx + endMarker.length) >= 0)
  ) {
    throw new Error(
      `Duplicate Pharos managed markers (${beginMarker} / ${endMarker}) in ${fileLabel}. Remove duplicate blocks before re-running setup.`,
    );
  }

  const block = `${beginMarker}\n${body.trim()}\n${endMarker}`;
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + endMarker.length);
    const next = `${before}${block}${after}`;
    return { content: next, changed: next !== existing, created: false };
  }

  const trimmed = existing.trimEnd();
  const next = trimmed.length > 0 ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  return { content: next, changed: true, created: trimmed.length === 0 };
}

export function removeManagedBlock(
  existing: string,
  beginMarker: string,
  endMarker: string,
  fileLabel = 'file',
): { content: string; removed: boolean } {
  const startIdx = existing.indexOf(beginMarker);
  const endIdx = existing.indexOf(endMarker);
  if ((startIdx >= 0 && endIdx < 0) || (startIdx < 0 && endIdx >= 0) || (startIdx >= 0 && endIdx < startIdx)) {
    throw new Error(
      `Unbalanced Pharos managed markers (${beginMarker} / ${endMarker}) in ${fileLabel}. Repair or remove the partial marker before uninstalling.`,
    );
  }
  if (
    startIdx >= 0 &&
    (existing.indexOf(beginMarker, startIdx + beginMarker.length) >= 0 ||
      existing.indexOf(endMarker, endIdx + endMarker.length) >= 0)
  ) {
    throw new Error(
      `Duplicate Pharos managed markers (${beginMarker} / ${endMarker}) in ${fileLabel}. Remove duplicate blocks before uninstalling.`,
    );
  }
  if (startIdx < 0) {
    return { content: existing, removed: false };
  }
  const before = existing.slice(0, startIdx).trimEnd();
  const after = existing.slice(endIdx + endMarker.length).trimStart();
  const joined = [before, after].filter(Boolean).join('\n\n');
  return { content: joined ? `${joined}\n` : '', removed: true };
}

function validateMcpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid --url "${rawUrl}": expected an http:// or https:// MCP endpoint URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid --url "${rawUrl}": protocol must be http: or https:.`);
  }
  return parsed.toString();
}

function extractUrlOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function assertSafeCredentialUrl(rawUrl: string): void {
  const parsed = new URL(validateMcpUrl(rawUrl));
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `Refusing to configure credentials for non-loopback http:// URL "${rawUrl}". Use https:// for remote Pharos endpoints.`,
    );
  }
}

function assertNotSymlink(filePath: string, boundaryDir?: string): void {
  const absPath = resolve(filePath);
  if (boundaryDir) {
    const absBoundary = resolve(boundaryDir);
    const rel = relative(absBoundary, absPath);
    if (rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
      let cur = absBoundary;
      for (const part of rel.split(sep).filter(Boolean)) {
        cur = join(cur, part);
        try {
          const st = lstatSync(cur);
          if (st.isSymbolicLink()) {
            throw new Error(`Refusing to read or write symlinked path: ${cur}`);
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'ENOENT') break;
          throw err;
        }
      }
    }
  }

  try {
    const st = lstatSync(absPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to read or write symlinked config file: ${absPath}`);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') throw err;
  }
}

function pathExistsNoFollow(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return false;
    throw err;
  }
}

function readNonSymlinkTextFile(filePath: string, boundaryDir?: string): string {
  assertNotSymlink(filePath, boundaryDir);
  const st = lstatSync(filePath);
  if (!st.isFile()) {
    throw new Error(`Expected regular file at ${filePath}.`);
  }
  return readFileSync(filePath, 'utf8');
}

function resolveAuthToken(options: SetupCommandOptions): string | undefined {
  if (options.token && options.tokenEnv) {
    throw new Error('Specify either --token or --token-env, not both.');
  }
  if (options.tokenEnv) {
    const envName = options.tokenEnv.trim();
    const envSource = options.env ?? process.env;
    const value = envSource[envName]?.trim();
    if (!value) {
      throw new Error(`Environment variable "${envName}" (from --token-env) is empty or not set.`);
    }
    return value;
  }
  return options.token;
}

function safeParseJsonConfig(
  configPath: string,
  boundaryDir?: string,
): Record<string, unknown> {
  assertNotSymlink(configPath, boundaryDir);
  if (!pathExistsNoFollow(configPath)) return {};
  const raw = readNonSymlinkTextFile(configPath, boundaryDir).trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Deliberately omit raw JSON snippet from error message so tokens/secrets are never echoed.
    throw new Error(
      `Invalid JSON in ${configPath}. Fix the JSON syntax manually before running pharos setup.`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object at top level in ${configPath}.`);
  }
  return parsed as Record<string, unknown>;
}

function ensureDir(dir: string, dryRun: boolean, boundaryDir?: string): void {
  assertNotSymlink(dir, boundaryDir);
  if (!dryRun) mkdirSync(dir, { recursive: true });
}

function enforceFileMode(filePath: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(filePath, mode);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // Only ignore filesystems that do not implement POSIX chmod; fail closed on EPERM/EACCES.
    if (code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS') return;
    throw err;
  }
}

function assertRegularFileOrAbsent(filePath: string, boundaryDir?: string): void {
  assertNotSymlink(filePath, boundaryDir);
  if (pathExistsNoFollow(filePath) && !lstatSync(filePath).isFile()) {
    throw new Error(`Refusing to use non-regular file path: ${resolve(filePath)}`);
  }
}

function assertReadableRegularFileOrAbsent(filePath: string, boundaryDir?: string): void {
  assertRegularFileOrAbsent(filePath, boundaryDir);
  if (pathExistsNoFollow(filePath)) {
    const fd = openSync(filePath, 'r');
    closeSync(fd);
  }
}

function assertDirectoryOrAbsent(dirPath: string, boundaryDir?: string): void {
  assertNotSymlink(dirPath, boundaryDir);
  if (pathExistsNoFollow(dirPath) && !lstatSync(dirPath).isDirectory()) {
    throw new Error(`Refusing to use non-directory path: ${resolve(dirPath)}`);
  }
}

function assertWritableDirectory(dirPath: string, boundaryDir?: string): void {
  assertDirectoryOrAbsent(dirPath, boundaryDir);
  if (pathExistsNoFollow(dirPath)) {
    // Require read, write, and search permissions so atomic writes and cleanup readdir/rmdir succeed.
    accessSync(dirPath, fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK);
  }
}

function assertDeepestExistingAncestorWritable(dirPath: string, boundaryDir?: string): void {
  const absBoundary = boundaryDir ? resolve(boundaryDir) : null;
  let cur = resolve(dirPath);
  while (true) {
    if (pathExistsNoFollow(cur)) {
      assertWritableDirectory(cur, boundaryDir);
      return;
    }
    const parent = dirname(cur);
    if (parent === cur) return;
    if (absBoundary && cur === absBoundary) return;
    cur = parent;
  }
}

function assertValidBackupTarget(filePath: string, boundaryDir?: string): void {
  const bakPath = `${resolve(filePath)}.pre-pharos.bak`;
  assertNotSymlink(bakPath, boundaryDir);
  if (pathExistsNoFollow(bakPath) && !lstatSync(bakPath).isFile()) {
    throw new Error(`Refusing to use non-regular backup file: ${bakPath}`);
  }
}

function createBackupOnce(filePath: string, boundaryDir?: string): void {
  const targetPath = resolve(filePath);
  if (!pathExistsNoFollow(targetPath)) return;
  const bakPath = `${targetPath}.pre-pharos.bak`;
  assertNotSymlink(bakPath, boundaryDir);
  const existing = readFileSync(targetPath);
  try {
    writeFileSync(bakPath, existing, { flag: 'wx', mode: 0o600 });
    enforceFileMode(bakPath, 0o600);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EEXIST') {
      assertNotSymlink(bakPath, boundaryDir);
      const bakStat = lstatSync(bakPath);
      if (!bakStat.isFile()) {
        throw new Error(`Refusing to use non-regular backup file: ${bakPath}`);
      }
      enforceFileMode(bakPath, 0o600);
    } else {
      throw err;
    }
  }
}

function resolvePreservingBackupTarget(
  filePath: string,
  boundaryDir?: string,
): { path: string; needsWrite: boolean; existing: Buffer } | null {
  const targetPath = resolve(filePath);
  assertRegularFileOrAbsent(targetPath, boundaryDir);
  if (!pathExistsNoFollow(targetPath)) return null;
  const existing = readFileSync(targetPath);
  const primaryBak = `${targetPath}.pre-pharos.bak`;
  assertNotSymlink(primaryBak, boundaryDir);
  if (!pathExistsNoFollow(primaryBak)) {
    return { path: primaryBak, needsWrite: true, existing };
  }
  const primaryStat = lstatSync(primaryBak);
  if (!primaryStat.isFile()) {
    throw new Error(`Refusing to use non-regular backup file: ${primaryBak}`);
  }
  if (readFileSync(primaryBak).equals(existing)) {
    return { path: primaryBak, needsWrite: false, existing };
  }
  // Primary backup holds an earlier version; select a distinct non-clobbering backup slot.
  const digest = createHash('sha256').update(existing).digest('hex').slice(0, 8);
  for (let seq = 0; seq < 100; seq += 1) {
    const suffix = seq === 0 ? digest : `${digest}-${seq}`;
    const distinctBak = `${targetPath}.pre-pharos-removed-${suffix}.bak`;
    assertNotSymlink(distinctBak, boundaryDir);
    if (!pathExistsNoFollow(distinctBak)) {
      return { path: distinctBak, needsWrite: true, existing };
    }
    const distinctStat = lstatSync(distinctBak);
    if (!distinctStat.isFile()) {
      throw new Error(`Refusing to use non-regular backup file: ${distinctBak}`);
    }
    if (readFileSync(distinctBak).equals(existing)) {
      return { path: distinctBak, needsWrite: false, existing };
    }
  }
  throw new Error(`Unable to allocate distinct backup file for ${targetPath}.`);
}

function assertValidPreservingBackupTarget(filePath: string, boundaryDir?: string): void {
  assertValidBackupTarget(filePath, boundaryDir);
  resolvePreservingBackupTarget(filePath, boundaryDir);
}

function createPreservingBackup(filePath: string, boundaryDir?: string): string | null {
  const resolved = resolvePreservingBackupTarget(filePath, boundaryDir);
  if (!resolved) return null;
  if (resolved.needsWrite) {
    writeFileSync(resolved.path, resolved.existing, { flag: 'wx', mode: 0o600 });
  }
  enforceFileMode(resolved.path, 0o600);
  return resolved.path;
}

function containsOnlyPharosBackups(dirPath: string, boundaryDir?: string): boolean {
  assertNotSymlink(dirPath, boundaryDir);
  if (!pathExistsNoFollow(dirPath) || !lstatSync(dirPath).isDirectory()) return false;
  const entries = readdirSync(dirPath);
  for (const name of entries) {
    const child = join(dirPath, name);
    const st = lstatSync(child);
    if (st.isSymbolicLink()) {
      // Unrelated user symlinks indicate user-owned content; preserve rather than failing reinstall.
      return false;
    }
    if (st.isDirectory()) {
      if (!containsOnlyPharosBackups(child, boundaryDir)) return false;
    } else if (st.isFile()) {
      if (!PHAROS_BACKUP_FILENAME_RE.test(name)) return false;
    } else {
      return false;
    }
  }
  return true;
}

interface FileSnapshot {
  content: string;
  mode?: number;
}

function captureFileSnapshot(filePath: string, boundaryDir?: string): FileSnapshot | null {
  assertNotSymlink(filePath, boundaryDir);
  if (!pathExistsNoFollow(filePath)) return null;
  const content = readNonSymlinkTextFile(filePath, boundaryDir);
  let mode: number | undefined;
  if (process.platform !== 'win32') {
    try {
      mode = lstatSync(filePath).mode & 0o777;
    } catch {
      mode = undefined;
    }
  }
  return mode !== undefined ? { content, mode } : { content };
}

function restoreFileSnapshot(
  filePath: string,
  snapshot: FileSnapshot | null,
  boundaryDir?: string,
): void {
  if (snapshot === null) {
    rmSync(filePath, { force: true });
    return;
  }
  writeAtomicTextFile(filePath, snapshot.content, false, {
    ...(snapshot.mode !== undefined ? { mode: snapshot.mode, exactMode: true } : {}),
    boundaryDir,
  });
}

function rmdirIfEmpty(dirPath: string, boundaryDir?: string): boolean {
  assertNotSymlink(dirPath, boundaryDir);
  if (!pathExistsNoFollow(dirPath) || !lstatSync(dirPath).isDirectory()) return false;
  if (readdirSync(dirPath).length === 0) {
    rmdirSync(dirPath);
    return true;
  }
  return false;
}

function writeAtomicTextFile(
  path: string,
  content: string,
  dryRun: boolean,
  options?: {
    mode?: number;
    exactMode?: boolean;
    backupOnce?: boolean;
    preserveDistinctBackup?: boolean;
    boundaryDir?: string;
  },
): void {
  // Always reject symlinked destinations (and symlinked ancestor dirs within boundaryDir),
  // and validate backup targets before dry-run returns so dry-run surfaces safety errors too.
  assertNotSymlink(path, options?.boundaryDir);
  if (options?.preserveDistinctBackup) {
    assertValidPreservingBackupTarget(path, options?.boundaryDir);
  } else if (options?.backupOnce) {
    assertValidBackupTarget(path, options?.boundaryDir);
  }
  if (dryRun) return;

  const targetPath = resolve(path);
  mkdirSync(dirname(targetPath), { recursive: true });
  assertNotSymlink(targetPath, options?.boundaryDir);

  const existed = pathExistsNoFollow(targetPath);
  if (existed) {
    const targetStat = lstatSync(targetPath);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      throw new Error(`Refusing to overwrite non-regular or symlinked file: ${targetPath}`);
    }
  }

  // Preserve tighter permissions from existing files (e.g. 0600 files holding other servers' secrets),
  // unless exactMode is explicitly requested (e.g. rollback restoring a previously captured mode).
  let existingMode: number | undefined;
  if (existed && process.platform !== 'win32') {
    try {
      existingMode = statSync(targetPath).mode & 0o777;
    } catch {
      existingMode = undefined;
    }
  }

  let effectiveMode = options?.mode ?? existingMode;
  if (!options?.exactMode && existingMode !== undefined && options?.mode !== undefined) {
    // Keep the stricter permission bits (never widen a 0600 file to 0644).
    effectiveMode = existingMode & options.mode;
    if ((effectiveMode & 0o600) === 0) {
      effectiveMode = options.mode;
    }
  }

  if (options?.preserveDistinctBackup && existed) {
    createPreservingBackup(targetPath, options?.boundaryDir);
  } else if (options?.backupOnce && existed) {
    createBackupOnce(targetPath, options?.boundaryDir);
  }

  const tmpPath = join(
    dirname(targetPath),
    `.pharos-tmp-${process.pid}-${randomBytes(8).toString('hex')}`,
  );
  try {
    // Create temp file exclusively with restrictive mode from the start (no symlink follow / 0644 window).
    writeFileSync(tmpPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      ...(effectiveMode !== undefined ? { mode: effectiveMode } : {}),
    });
    if (effectiveMode !== undefined) {
      enforceFileMode(tmpPath, effectiveMode);
    }
    assertNotSymlink(targetPath, options?.boundaryDir);
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (pathExistsNoFollow(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      /* ignore temp cleanup failure */
    }
    throw err;
  }
}

function isPharosManagedDir(dir: string, boundaryDir?: string): boolean {
  assertNotSymlink(dir, boundaryDir);
  if (!pathExistsNoFollow(dir) || !lstatSync(dir).isDirectory()) return false;
  const marker = join(dir, MANAGED_SKILL_MARKER);
  assertNotSymlink(marker, boundaryDir);
  if (!pathExistsNoFollow(marker)) return false;
  return lstatSync(marker).isFile();
}

function resolvePhysicalRelativePath(rootDir: string, targetPath: string): string | null {
  const absRoot = resolve(rootDir);
  const absTarget = resolve(targetPath);
  const rel = relative(absRoot, absTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  const parts = rel.split(sep).filter(Boolean);
  let curDir = absRoot;
  const physicalParts: string[] = [];
  for (const part of parts) {
    let entries: string[];
    try {
      entries = readdirSync(curDir);
    } catch {
      return null;
    }
    let matched: string | undefined;
    if (entries.includes(part)) {
      matched = part;
    } else {
      // Resolve via kernel equivalence (ASCII/Unicode case-folding such as Σ.md <-> ς.md, or NFC/NFD)
      // without relying on toLowerCase() string comparisons.
      const requestedPath = join(curDir, part);
      if (pathExistsNoFollow(requestedPath)) {
        const sameInodeEntries = entries.filter((entry) =>
          sameFilesystemEntry(join(curDir, entry), requestedPath),
        );
        if (sameInodeEntries.length === 1) {
          matched = sameInodeEntries[0]!;
        } else if (sameInodeEntries.length > 1) {
          // Disambiguate when an unrelated hardlink in the same directory shares the inode.
          // Use Unicode Simple_Case_Folding (RegExp 'iu') over NFC strings instead of localeCompare
          // so compatibility lookalikes (e.g. fullwidth 'ｇuide.md' vs 'guide.md') stay distinct.
          const escapedPart = part.normalize('NFC').replace(/[.*+?^$|()[\]{}\\]/g, '\\$&');
          const ciRegex = new RegExp(`^${escapedPart}$`, 'iu');
          const foldedMatches = sameInodeEntries.filter((entry) =>
            ciRegex.test(entry.normalize('NFC')),
          );
          if (foldedMatches.length === 1) {
            matched = foldedMatches[0]!;
          }
        }
      }
    }
    if (matched === undefined) return null;
    const nextPath = join(curDir, matched);
    try {
      if (lstatSync(nextPath).isSymbolicLink()) return null;
    } catch {
      return null;
    }
    physicalParts.push(matched);
    curDir = nextPath;
  }
  return physicalParts.join('/');
}

function dirWouldBeEmptyAfterDeleting(
  dirPath: string,
  deletedPaths: ReadonlySet<string>,
  prunableDirs: ReadonlySet<string>,
  boundaryDir?: string,
): boolean {
  assertNotSymlink(dirPath, boundaryDir);
  if (!pathExistsNoFollow(dirPath) || !lstatSync(dirPath).isDirectory()) return true;
  // Resolve planned paths against physical directory entries segment-by-segment (without following
  // symlinks) so all case-insensitive filesystems (APFS, NTFS, Linux casefolded ext4) match
  // manifest casing against disk entries while distinct hard-linked filenames stay distinct.
  const physicalDeleted = new Set<string>();
  for (const p of deletedPaths) {
    const relKey = resolvePhysicalRelativePath(dirPath, p);
    if (relKey !== null) physicalDeleted.add(relKey);
  }
  const physicalPrunable = new Set<string>();
  for (const p of prunableDirs) {
    const relKey = resolvePhysicalRelativePath(dirPath, p);
    if (relKey !== null) physicalPrunable.add(relKey);
  }

  const walk = (currentDir: string, relPrefix: string): boolean => {
    assertNotSymlink(currentDir, boundaryDir);
    if (!pathExistsNoFollow(currentDir) || !lstatSync(currentDir).isDirectory()) return true;
    for (const name of readdirSync(currentDir)) {
      const child = resolve(currentDir, name);
      const st = lstatSync(child);
      if (st.isSymbolicLink()) {
        // Untracked user symlinks are never deleted by live uninstall, so the directory is retained.
        return false;
      }
      const relKey = relPrefix ? `${relPrefix}/${name}` : name;
      if (st.isDirectory()) {
        // Only recurse into directories that live uninstall will actually prune; untracked dirs stay.
        if (!physicalPrunable.has(relKey)) return false;
        if (!walk(child, relKey)) return false;
      } else if (!physicalDeleted.has(relKey)) {
        return false;
      }
    }
    return true;
  };

  return walk(dirPath, '');
}

function listRelativeSkillFiles(rootDir: string, currentDir = rootDir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(currentDir)) {
    if (currentDir === rootDir && name === MANAGED_SKILL_MARKER) continue;
    const full = join(currentDir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listRelativeSkillFiles(rootDir, full));
    } else if (st.isFile()) {
      // Verify actual readability and lossless manifest round-trip upfront before any client mutation.
      const fd = openSync(full, 'r');
      closeSync(fd);
      const rel = relative(rootDir, full).split(sep).join('/');
      if (!isSafeRelativePosixPath(rel)) {
        throw new Error(`Unsupported relative path in bundled skill directory: ${full}`);
      }
      out.push(rel);
    } else {
      throw new Error(`Unsupported entry in bundled skill directory: ${full}`);
    }
  }
  return out.sort();
}

function matchesBundledOrLegacySkillFile(
  rel: string,
  destFile: string,
  currentBundleFile?: string,
): boolean {
  const destBuf = readFileSync(destFile);
  if (currentBundleFile && existsSync(currentBundleFile) && statSync(currentBundleFile).isFile()) {
    if (destBuf.equals(readFileSync(currentBundleFile))) return true;
  }
  const legacyDigests = LEGACY_BUNDLED_SKILL_SHA256[rel];
  if (!legacyDigests || legacyDigests.length === 0) return false;
  const normalized = destBuf.toString('utf8').replace(/\r\n/g, '\n');
  const digest = createHash('sha256').update(normalized, 'utf8').digest('hex');
  return legacyDigests.includes(digest);
}

function isSafeRelativePosixPath(rel: string): boolean {
  if (!rel || rel.startsWith('/') || /[\0\r\n\\]/.test(rel)) return false;
  const parts = rel.split('/');
  return parts.every((p) => p.length > 0 && p !== '.' && p !== '..');
}

function parseManagedSkillManifest(markerPath: string, boundaryDir?: string): string[] | null {
  assertRegularFileOrAbsent(markerPath, boundaryDir);
  if (!pathExistsNoFollow(markerPath)) return null;
  const raw = readNonSymlinkTextFile(markerPath, boundaryDir);
  const files: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('managed-file: ')) continue;
    // Preserve leading/trailing spaces verbatim so valid POSIX filenames round-trip without collision.
    const rel = line.slice('managed-file: '.length);
    if (isSafeRelativePosixPath(rel)) files.push(rel);
  }
  return files.length > 0 ? files : null;
}

function resolveFallbackManagedSkillFiles(skillSourceOverride?: string): string[] {
  try {
    return listRelativeSkillFiles(resolveBundledSkillDir(skillSourceOverride));
  } catch {
    return [];
  }
}

function copyFileAtomic(
  srcFile: string,
  destFile: string,
  boundaryDir?: string,
  replaceCasePath?: string,
): void {
  const targetPath = resolve(destFile);
  assertRegularFileOrAbsent(targetPath, boundaryDir);
  const data = readFileSync(srcFile);
  // Use a short independent temp basename so valid 240-byte POSIX filenames never exceed NAME_MAX.
  const tmpPath = join(
    dirname(targetPath),
    `.pharos-tmp-${process.pid}-${randomBytes(8).toString('hex')}`,
  );
  let oldBackupPath: string | null = null;
  let renamedNew = false;
  try {
    writeFileSync(tmpPath, data, { flag: 'wx' });
    assertNotSymlink(targetPath, boundaryDir);
    if (replaceCasePath !== undefined) {
      // Rename old cased entry to a sibling backup instead of unlinking so rollback restores it if renameSync fails.
      const oldTarget = resolve(replaceCasePath);
      assertRegularFileOrAbsent(oldTarget, boundaryDir);
      if (pathExistsNoFollow(oldTarget)) {
        oldBackupPath = join(
          dirname(oldTarget),
          `.pharos-old-${process.pid}-${randomBytes(8).toString('hex')}`,
        );
        renameSync(oldTarget, oldBackupPath);
      }
    }
    renameSync(tmpPath, targetPath);
    renamedNew = true;
    if (oldBackupPath !== null && pathExistsNoFollow(oldBackupPath)) {
      rmSync(oldBackupPath, { force: true });
    }
  } catch (err) {
    if (
      !renamedNew &&
      oldBackupPath !== null &&
      pathExistsNoFollow(oldBackupPath) &&
      replaceCasePath !== undefined
    ) {
      try {
        renameSync(oldBackupPath, resolve(replaceCasePath));
      } catch {
        /* ignore rollback failure */
      }
    }
    try {
      if (pathExistsNoFollow(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      /* ignore temp cleanup failure */
    }
    throw err;
  }
}

function assertSkillRelativePathsPrevalidated(
  skillDir: string,
  relPaths: readonly string[],
  boundaryDir?: string,
  requireReadable = false,
): void {
  const resolvedSkill = resolve(skillDir);
  const checkedDirs = new Set<string>();
  for (const rel of relPaths) {
    if (!isSafeRelativePosixPath(rel)) continue;
    const parts = rel.split('/');
    let cur = resolvedSkill;
    for (let i = 0; i < parts.length - 1; i += 1) {
      cur = join(cur, parts[i]!);
      if (!checkedDirs.has(cur)) {
        checkedDirs.add(cur);
        assertWritableDirectory(cur, boundaryDir);
      }
    }
    const targetFile = resolve(skillDir, ...parts);
    if (!targetFile.startsWith(`${resolvedSkill}${sep}`)) continue;
    if (requireReadable) {
      assertReadableRegularFileOrAbsent(targetFile, boundaryDir);
    } else {
      assertRegularFileOrAbsent(targetFile, boundaryDir);
    }
  }
}

interface ManagedSkillRemovalPlan {
  existed: boolean;
  isManaged: boolean;
  inventoryFailed: boolean;
  filesToDelete: string[];
  plannedDeletedPaths: string[];
  dirsToPrune: Set<string>;
  willRemoveDir: boolean;
}

function planManagedSkillRemoval(
  targetDir: string,
  boundaryDir?: string,
  skillSourceOverride?: string,
): ManagedSkillRemovalPlan {
  if (!pathExistsNoFollow(targetDir)) {
    return {
      existed: false,
      isManaged: false,
      inventoryFailed: false,
      filesToDelete: [],
      plannedDeletedPaths: [],
      dirsToPrune: new Set(),
      willRemoveDir: true,
    };
  }
  if (!isPharosManagedDir(targetDir, boundaryDir)) {
    return {
      existed: true,
      isManaged: false,
      inventoryFailed: false,
      filesToDelete: [],
      plannedDeletedPaths: [],
      dirsToPrune: new Set(),
      willRemoveDir: false,
    };
  }
  const markerPath = join(targetDir, MANAGED_SKILL_MARKER);
  const manifestFiles = parseManagedSkillManifest(markerPath, boundaryDir);
  let fallbackBundledDir: string | null = null;
  let managedFiles: string[];
  if (manifestFiles !== null) {
    managedFiles = manifestFiles;
  } else {
    try {
      fallbackBundledDir = resolveBundledSkillDir(skillSourceOverride);
      managedFiles = listRelativeSkillFiles(fallbackBundledDir);
    } catch {
      return {
        existed: true,
        isManaged: true,
        inventoryFailed: true,
        filesToDelete: [],
        plannedDeletedPaths: [],
        dirsToPrune: new Set(),
        willRemoveDir: false,
      };
    }
  }

  const resolvedTarget = resolve(targetDir);
  const filesToDelete: string[] = [];
  const dirsToPrune = new Set<string>();
  for (const rel of managedFiles) {
    if (!isSafeRelativePosixPath(rel)) continue;
    const filePath = resolve(targetDir, ...rel.split('/'));
    if (!filePath.startsWith(`${resolvedTarget}${sep}`)) continue;
    assertNotSymlink(filePath, boundaryDir);
    if (pathExistsNoFollow(filePath) && lstatSync(filePath).isFile()) {
      // Without a manifest (legacy 1-line marker), only remove files matching current bundled
      // bytes or an exact previous-release bundled digest so user-edited files are never deleted.
      if (fallbackBundledDir !== null) {
        const bundledFile = join(fallbackBundledDir, ...rel.split('/'));
        if (!matchesBundledOrLegacySkillFile(rel, filePath, bundledFile)) {
          continue;
        }
      }
      filesToDelete.push(filePath);
    }
    let cur = dirname(filePath);
    while (cur !== resolvedTarget && cur.startsWith(`${resolvedTarget}${sep}`)) {
      dirsToPrune.add(cur);
      cur = dirname(cur);
    }
  }

  const plannedDeletedPaths = [
    ...filesToDelete,
    ...(pathExistsNoFollow(markerPath) ? [resolve(markerPath)] : []),
  ];
  const willRemoveDir = dirWouldBeEmptyAfterDeleting(
    targetDir,
    new Set(plannedDeletedPaths),
    dirsToPrune,
    boundaryDir,
  );
  return {
    existed: true,
    isManaged: true,
    inventoryFailed: false,
    filesToDelete,
    plannedDeletedPaths,
    dirsToPrune,
    willRemoveDir,
  };
}

function assertSkillDirPrevalidated(
  skillDir: string,
  boundaryDir?: string,
  sourceDir?: string,
  legacySourceOverride?: string,
): ManagedSkillRemovalPlan | null {
  // Always validate the complete source bundle inventory upfront even when target skillDir does not exist yet.
  const sourceFiles = sourceDir !== undefined ? listRelativeSkillFiles(sourceDir) : [];
  assertDirectoryOrAbsent(skillDir, boundaryDir);
  if (!pathExistsNoFollow(skillDir)) {
    if (sourceDir !== undefined) {
      assertDeepestExistingAncestorWritable(dirname(skillDir), boundaryDir);
      return null;
    }
    return planManagedSkillRemoval(skillDir, boundaryDir, legacySourceOverride);
  }
  const markerPath = join(skillDir, MANAGED_SKILL_MARKER);
  assertReadableRegularFileOrAbsent(markerPath, boundaryDir);
  const isManaged = isPharosManagedDir(skillDir, boundaryDir);
  const willManage =
    sourceDir !== undefined
      ? isManaged || containsOnlyPharosBackups(skillDir, boundaryDir)
      : isManaged;
  if (!willManage) {
    return sourceDir === undefined
      ? planManagedSkillRemoval(skillDir, boundaryDir, legacySourceOverride)
      : null;
  }

  // Verify the managed skill directory itself permits replacement/deletion.
  assertWritableDirectory(skillDir, boundaryDir);

  const pathsToCheck = new Set<string>();
  const manifest = parseManagedSkillManifest(markerPath, boundaryDir);
  if (sourceDir !== undefined) {
    for (const rel of sourceFiles) pathsToCheck.add(rel);
    if (manifest) {
      for (const rel of manifest) pathsToCheck.add(rel);
    }
  } else {
    for (const rel of manifest ?? resolveFallbackManagedSkillFiles(legacySourceOverride)) {
      pathsToCheck.add(rel);
    }
  }
  // When no manifest exists (legacy 1-line marker), existing files are read to compare digests/bytes.
  assertSkillRelativePathsPrevalidated(skillDir, [...pathsToCheck], boundaryDir, manifest === null);

  if (sourceDir === undefined) {
    const plan = planManagedSkillRemoval(skillDir, boundaryDir, legacySourceOverride);
    // Only require a writable parent directory when uninstall will actually remove skillDir itself.
    if (plan.willRemoveDir) {
      assertWritableDirectory(dirname(skillDir), boundaryDir);
    }
    return plan;
  }
  return null;
}

function sameFilesystemEntry(pathA: string, pathB: string): boolean {
  try {
    const a = lstatSync(pathA);
    const b = lstatSync(pathB);
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

export function isCaseFoldedAlias(
  targetDir: string,
  rel: string,
  prevRel: string,
  destFile: string,
  prevPath: string,
): boolean {
  if (rel === prevRel) return false;
  if (!sameFilesystemEntry(destFile, prevPath)) return false;
  // Two paths alias the exact same physical directory entry if and only if both resolve
  // to the exact same physical relative path under targetDir (rejecting distinct hardlinks
  // such as other.md/Other.md vs guide.md while preserving valid renames even alongside hardlinks).
  const physicalDest = resolvePhysicalRelativePath(targetDir, destFile);
  if (physicalDest === null) return false;
  const physicalPrev = resolvePhysicalRelativePath(targetDir, prevPath);
  return physicalPrev !== null && physicalDest === physicalPrev;
}

function findCaseRenamedPrevEntry(
  rel: string,
  destFile: string,
  prevManifest: readonly string[] | null,
  targetDir: string,
): string | null {
  if (!prevManifest) return null;
  for (const prevRel of prevManifest) {
    if (prevRel === rel) continue;
    const prevPath = join(targetDir, ...prevRel.split('/'));
    if (pathExistsNoFollow(prevPath) && isCaseFoldedAlias(targetDir, rel, prevRel, destFile, prevPath)) {
      return prevRel;
    }
  }
  return null;
}

function syncManagedSkillCopy(
  sourceDir: string,
  targetDir: string,
  client: SupportedAgentClient,
  dryRun: boolean,
  actions: SetupActionRecord[],
  boundaryDir?: string,
): void {
  assertSkillDirPrevalidated(targetDir, boundaryDir, sourceDir);
  const existed = pathExistsNoFollow(targetDir);
  if (
    existed &&
    !isPharosManagedDir(targetDir, boundaryDir) &&
    !containsOnlyPharosBackups(targetDir, boundaryDir)
  ) {
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail:
        'existing skill folder has no .pharos-managed marker; left untouched (remove it or add .pharos-managed to let pharos setup manage it)',
    });
    return;
  }

  const nextFiles = listRelativeSkillFiles(sourceDir);
  const markerPath = join(targetDir, MANAGED_SKILL_MARKER);
  const prevManifest = existed ? parseManagedSkillManifest(markerPath, boundaryDir) : null;
  const trackedPrevSet = prevManifest ? new Set(prevManifest) : null;

  const managedFilesWritten: string[] = [];
  const caseRenamedPrevSet = new Set<string>();
  const nextSet = new Set(nextFiles);

  if (!dryRun) {
    assertNotSymlink(dirname(targetDir), boundaryDir);
    mkdirSync(dirname(targetDir), { recursive: true });
    ensureDir(targetDir, false, boundaryDir);
  }

  for (const rel of nextFiles) {
    const srcFile = join(sourceDir, ...rel.split('/'));
    const destFile = join(targetDir, ...rel.split('/'));
    let caseRenamedPrev: string | null = null;
    if (existed && pathExistsNoFollow(destFile)) {
      assertRegularFileOrAbsent(destFile, boundaryDir);
      caseRenamedPrev = findCaseRenamedPrevEntry(rel, destFile, prevManifest, targetDir);
      const isTrackedCollision =
        trackedPrevSet !== null
          ? trackedPrevSet.has(rel) || caseRenamedPrev !== null
          : matchesBundledOrLegacySkillFile(rel, destFile, srcFile);
      if (!isTrackedCollision) {
        actions.push({
          client,
          action: 'preserve',
          path: destFile,
          detail: 'kept untracked user file colliding with bundled skill file',
        });
        continue;
      }
      if (caseRenamedPrev !== null) {
        caseRenamedPrevSet.add(caseRenamedPrev);
      }
    }
    if (!dryRun) {
      ensureDir(dirname(destFile), false, boundaryDir);
      const replaceCasePath =
        caseRenamedPrev !== null ? join(targetDir, ...caseRenamedPrev.split('/')) : undefined;
      copyFileAtomic(srcFile, destFile, boundaryDir, replaceCasePath);
    }
    managedFilesWritten.push(rel);
  }

  if (!dryRun) {
    // Remove only stale previously-managed files no longer in sourceDir (preserve user-added files
    // and skip case-only renamed entries already replaced under their new casing).
    const dirsToPrune = new Set<string>();
    const resolvedTarget = resolve(targetDir);
    for (const rel of prevManifest ?? []) {
      if (nextSet.has(rel) || caseRenamedPrevSet.has(rel) || !isSafeRelativePosixPath(rel)) continue;
      const staleFile = resolve(targetDir, ...rel.split('/'));
      if (!staleFile.startsWith(`${resolvedTarget}${sep}`)) continue;
      assertNotSymlink(staleFile, boundaryDir);
      if (pathExistsNoFollow(staleFile) && lstatSync(staleFile).isFile()) {
        rmSync(staleFile, { force: true });
        let cur = dirname(staleFile);
        while (cur !== resolvedTarget && cur.startsWith(`${resolvedTarget}${sep}`)) {
          dirsToPrune.add(cur);
          cur = dirname(cur);
        }
      }
    }
    for (const dir of [...dirsToPrune].sort((a, b) => b.length - a.length)) {
      rmdirIfEmpty(dir, boundaryDir);
    }

    const markerBody = [
      'Managed by `pharos setup`. Delete this file if you customize this folder manually.',
      ...managedFilesWritten.map((f) => `managed-file: ${f}`),
      '',
    ].join('\n');
    writeAtomicTextFile(markerPath, markerBody, false, { boundaryDir });
  }
  actions.push({
    client,
    action: existed ? 'update' : 'create',
    path: targetDir,
    detail: 'pharos-reporter skill (SKILL.md, style guide, examples)',
  });
}

function removeManagedSkillDir(
  targetDir: string,
  client: SupportedAgentClient,
  dryRun: boolean,
  actions: SetupActionRecord[],
  label: string,
  boundaryDir?: string,
  skillSourceOverride?: string,
): {
  plannedDeletedPaths: string[];
  prunedDirs: string[];
  removedDir: boolean;
  inventoryFailed: boolean;
} {
  const plan = assertSkillDirPrevalidated(targetDir, boundaryDir, undefined, skillSourceOverride)!;
  if (!plan.existed) {
    return { plannedDeletedPaths: [], prunedDirs: [], removedDir: true, inventoryFailed: false };
  }
  if (!plan.isManaged) {
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail: `kept ${label} (not managed by pharos setup)`,
    });
    return { plannedDeletedPaths: [], prunedDirs: [], removedDir: false, inventoryFailed: false };
  }
  if (plan.inventoryFailed) {
    // Never delete .pharos-managed if legacy inventory resolution fails — keep management state intact.
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail: `kept ${label} (unable to verify legacy managed files; .pharos-managed preserved)`,
    });
    return { plannedDeletedPaths: [], prunedDirs: [], removedDir: false, inventoryFailed: true };
  }

  const markerPath = join(targetDir, MANAGED_SKILL_MARKER);
  const { filesToDelete, plannedDeletedPaths, dirsToPrune } = plan;
  const prunedDirsList = [...dirsToPrune];

  let removedDir: boolean;
  if (dryRun) {
    removedDir = plan.willRemoveDir;
  } else {
    for (const filePath of filesToDelete) {
      rmSync(filePath, { force: true });
    }
    for (const dir of [...dirsToPrune].sort((a, b) => b.length - a.length)) {
      rmdirIfEmpty(dir, boundaryDir);
    }
    if (pathExistsNoFollow(markerPath)) {
      rmSync(markerPath, { force: true });
    }
    removedDir = rmdirIfEmpty(targetDir, boundaryDir);
  }
  if (removedDir) {
    actions.push({
      client,
      action: 'remove',
      path: targetDir,
      detail: `removed ${label}`,
    });
  } else {
    actions.push({
      client,
      action: 'preserve',
      path: targetDir,
      detail: `removed Pharos-managed files from ${label}; kept folder containing user-added files or backups`,
    });
  }
  return { plannedDeletedPaths, prunedDirs: prunedDirsList, removedDir, inventoryFailed: false };
}

function upsertMcpJsonConfig(options: {
  client: SupportedAgentClient;
  configPath: string;
  boundaryDir?: string;
  url?: string;
  token?: string;
  includeHttpType: boolean;
  dryRun: boolean;
  actions: SetupActionRecord[];
}): void {
  const { client, configPath, boundaryDir, url, token, includeHttpType, dryRun, actions } = options;
  assertNotSymlink(configPath, boundaryDir);
  const existed = pathExistsNoFollow(configPath);
  const doc = safeParseJsonConfig(configPath, boundaryDir);

  const servers =
    doc.mcpServers && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers)
      ? ({ ...(doc.mcpServers as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  const hasExisting = Object.prototype.hasOwnProperty.call(servers, 'pharos');
  const explicitOverride = url !== undefined || token !== undefined;

  if (hasExisting && !explicitOverride) {
    actions.push({
      client,
      action: 'preserve',
      path: configPath,
      detail: 'existing mcpServers.pharos entry preserved untouched',
    });
    return;
  }

  const existingEntry =
    hasExisting && typeof servers.pharos === 'object' && servers.pharos !== null
      ? (servers.pharos as Record<string, unknown>)
      : {};
  const existingUrl = typeof existingEntry.url === 'string' ? existingEntry.url : DEFAULT_MCP_URL;
  const targetUrl = url ? validateMcpUrl(url) : existingUrl;

  if (token) {
    assertSafeCredentialUrl(targetUrl);
  }

  const existingOrigin =
    hasExisting && typeof existingEntry.url === 'string'
      ? extractUrlOrigin(existingEntry.url)
      : null;
  const targetOrigin = extractUrlOrigin(targetUrl);
  const sameOrigin = Boolean(existingOrigin && targetOrigin && existingOrigin === targetOrigin);

  const nextEntry: Record<string, unknown> = includeHttpType
    ? { type: 'http', url: targetUrl }
    : { url: targetUrl };

  const existingHeaders =
    typeof existingEntry.headers === 'object' &&
    existingEntry.headers !== null &&
    !Array.isArray(existingEntry.headers)
      ? (existingEntry.headers as Record<string, unknown>)
      : undefined;
  const existingHttpHeaders =
    typeof existingEntry.http_headers === 'object' &&
    existingEntry.http_headers !== null &&
    !Array.isArray(existingEntry.http_headers)
      ? (existingEntry.http_headers as Record<string, unknown>)
      : undefined;
  const existingBearerTokenEnvVar =
    typeof existingEntry.bearer_token_env_var === 'string' && existingEntry.bearer_token_env_var.trim()
      ? existingEntry.bearer_token_env_var
      : undefined;

  if (token) {
    if (sameOrigin && existingHeaders) {
      const preserved: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(existingHeaders)) {
        if (k.toLowerCase() !== 'authorization') preserved[k] = v;
      }
      nextEntry.headers = { ...preserved, Authorization: `Bearer ${token}` };
    } else {
      nextEntry.headers = { Authorization: `Bearer ${token}` };
    }
  } else if (sameOrigin) {
    // Preserve existing credentials only when the endpoint origin (protocol + host + port) is unchanged.
    if (existingHeaders) nextEntry.headers = existingHeaders;
    if (existingHttpHeaders) nextEntry.http_headers = existingHttpHeaders;
    if (existingBearerTokenEnvVar) nextEntry.bearer_token_env_var = existingBearerTokenEnvVar;
  }

  servers.pharos = nextEntry;
  doc.mcpServers = servers;

  const hasAuthHeader = Boolean(
    nextEntry.headers || nextEntry.http_headers || nextEntry.bearer_token_env_var,
  );
  if (hasAuthHeader) {
    assertSafeCredentialUrl(targetUrl);
  }
  writeAtomicTextFile(configPath, `${JSON.stringify(doc, null, 2)}\n`, dryRun, {
    mode: 0o600,
    backupOnce: existed,
    ...(boundaryDir !== undefined ? { boundaryDir } : {}),
  });
  actions.push({
    client,
    action: existed ? 'update' : 'create',
    path: configPath,
    detail: `mcpServers.pharos -> ${targetUrl}${hasAuthHeader ? ' (Bearer auth configured)' : ''}`,
  });
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Detects any valid TOML declaration of `mcp_servers.pharos` outside Pharos's managed block:
 * - `[mcp_servers.pharos]` / `[mcp_servers."pharos"]` / `[mcp_servers.'pharos']` (or sub-tables)
 * - `mcp_servers.pharos... = ...` (dotted key form, quoted or unquoted)
 * - `pharos = ...` (or `"pharos" = ...` / `'pharos' = ...`) inside a `[mcp_servers]` table
 */
export function hasUnmanagedCodexPharosEntry(tomlText: string): boolean {
  let currentSection = '';
  const pharosTableRe =
    /^\s*\[\s*(?:["']?mcp_servers["']?)\s*\.\s*(?:pharos|"pharos"|'pharos')(\s*\.|\s*\])/;
  const dottedKeyRe =
    /^\s*(?:["']?mcp_servers["']?)\s*\.\s*(?:pharos|"pharos"|'pharos')(?:\s*\.|\s*=)/;
  const sectionHeaderRe = /^\s*\[([^\]]+)\]/;
  const pharosKeyInSectionRe = /^\s*(?:pharos|"pharos"|'pharos')\s*(?:\.|=)/;

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (pharosTableRe.test(line) || dottedKeyRe.test(line)) {
      return true;
    }
    const secMatch = line.match(sectionHeaderRe);
    if (secMatch?.[1]) {
      currentSection = secMatch[1].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    if (currentSection === 'mcp_servers' && pharosKeyInSectionRe.test(line)) {
      return true;
    }
  }
  return false;
}

function upsertCodexMcpToml(options: {
  configPath: string;
  boundaryDir?: string;
  url?: string;
  token?: string;
  dryRun: boolean;
  actions: SetupActionRecord[];
}): void {
  const { configPath, boundaryDir, url, token, dryRun, actions } = options;
  assertNotSymlink(configPath, boundaryDir);
  const existed = pathExistsNoFollow(configPath);
  const existing = existed ? readNonSymlinkTextFile(configPath, boundaryDir) : '';
  const hasManagedBlock = existing.includes(CODEX_MCP_BEGIN);
  const hasUnmanagedTable = !hasManagedBlock && hasUnmanagedCodexPharosEntry(existing);
  const explicitOverride = url !== undefined || token !== undefined;

  if ((hasManagedBlock || hasUnmanagedTable) && !explicitOverride) {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: configPath,
      detail: 'existing [mcp_servers.pharos] entry preserved untouched',
    });
    return;
  }

  if (hasUnmanagedTable && explicitOverride) {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: configPath,
      detail: 'existing unmanaged [mcp_servers.pharos] table preserved; edit config.toml manually to change it',
    });
    return;
  }

  // Extract existing url / Authorization / bearer_token_env_var inside our managed block
  let existingUrl = DEFAULT_MCP_URL;
  let existingAuth: string | undefined;
  let existingBearerTokenEnvVar: string | undefined;
  if (hasManagedBlock) {
    const start = existing.indexOf(CODEX_MCP_BEGIN);
    const end = existing.indexOf(CODEX_MCP_END);
    if (end > start) {
      const slice = existing.slice(start, end);
      const urlMatch = slice.match(/^\s*url\s*=\s*"([^"]+)"/m);
      if (urlMatch?.[1]) existingUrl = urlMatch[1];
      const authMatch = slice.match(/^\s*Authorization\s*=\s*"([^"]+)"/m);
      if (authMatch?.[1]) existingAuth = authMatch[1];
      const bearerEnvMatch = slice.match(/^\s*bearer_token_env_var\s*=\s*"([^"]+)"/m);
      if (bearerEnvMatch?.[1]) existingBearerTokenEnvVar = bearerEnvMatch[1];
    }
  }

  const targetUrl = url ? validateMcpUrl(url) : existingUrl;
  if (token) {
    assertSafeCredentialUrl(targetUrl);
  }

  const existingOrigin = hasManagedBlock ? extractUrlOrigin(existingUrl) : null;
  const targetOrigin = extractUrlOrigin(targetUrl);
  const sameOrigin = Boolean(existingOrigin && targetOrigin && existingOrigin === targetOrigin);

  // Only carry over prior credentials when updating within the exact same origin.
  const authValue = token ? `Bearer ${token}` : sameOrigin ? existingAuth : undefined;
  const bearerTokenEnvVar = token ? undefined : sameOrigin ? existingBearerTokenEnvVar : undefined;

  const lines = ['[mcp_servers.pharos]', `url = "${escapeTomlString(targetUrl)}"`];
  if (bearerTokenEnvVar) {
    lines.push(`bearer_token_env_var = "${escapeTomlString(bearerTokenEnvVar)}"`);
  }
  if (authValue) {
    lines.push('', '[mcp_servers.pharos.http_headers]', `Authorization = "${escapeTomlString(authValue)}"`);
  }

  const merged = upsertManagedBlock(
    existing,
    CODEX_MCP_BEGIN,
    CODEX_MCP_END,
    lines.join('\n'),
    configPath,
  );
  const hasAuth = Boolean(authValue || bearerTokenEnvVar);
  if (hasAuth) {
    assertSafeCredentialUrl(targetUrl);
  }
  if (merged.changed) {
    writeAtomicTextFile(configPath, merged.content, dryRun, {
      mode: 0o600,
      backupOnce: existed,
      ...(boundaryDir !== undefined ? { boundaryDir } : {}),
    });
    actions.push({
      client: 'codex',
      action: existed ? 'update' : 'create',
      path: configPath,
      detail: `[mcp_servers.pharos] -> ${targetUrl}${hasAuth ? ' (Bearer auth configured)' : ''}`,
    });
  } else {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: configPath,
      detail: '[mcp_servers.pharos] already up to date',
    });
  }
}

function prevalidateJsonMcpCredTransport(
  doc: Record<string, unknown>,
  options: { url?: string; token?: string },
): void {
  const servers = doc.mcpServers as Record<string, Record<string, unknown>> | undefined;
  const entry = servers && typeof servers.pharos === 'object' && servers.pharos !== null ? servers.pharos : undefined;
  const existingUrl = typeof entry?.url === 'string' ? entry.url : DEFAULT_MCP_URL;
  const targetUrl = options.url ? validateMcpUrl(options.url) : existingUrl;
  if (options.token) {
    assertSafeCredentialUrl(targetUrl);
    return;
  }
  if (!options.url || !entry) return;
  const existingOrigin = typeof entry.url === 'string' ? extractUrlOrigin(entry.url) : null;
  const targetOrigin = extractUrlOrigin(targetUrl);
  const sameOrigin = Boolean(existingOrigin && targetOrigin && existingOrigin === targetOrigin);
  const hasExistingCreds = Boolean(
    (typeof entry.headers === 'object' && entry.headers !== null && !Array.isArray(entry.headers)) ||
      (typeof entry.http_headers === 'object' &&
        entry.http_headers !== null &&
        !Array.isArray(entry.http_headers)) ||
      (typeof entry.bearer_token_env_var === 'string' && entry.bearer_token_env_var.trim()),
  );
  if (sameOrigin && hasExistingCreds) {
    assertSafeCredentialUrl(targetUrl);
  }
}

function validateCommandHandler(
  handler: unknown,
  label: string,
  filePath: string,
): void {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
    throw new Error(`Invalid "${label}" entry in ${filePath} (expected JSON object).`);
  }
  const rec = handler as { type?: unknown; command?: unknown };
  if (rec.type === 'command' && (typeof rec.command !== 'string' || !rec.command.trim())) {
    throw new Error(`Invalid "${label}.command" field in ${filePath} (expected non-empty string).`);
  }
}

const MANAGED_CLIENT_HOOK_EVENTS: readonly ManagedHookEventName[] = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'Stop',
];

function validateClientHooksDoc(
  configDoc: Record<string, unknown>,
  configPath: string,
): void {
  if (configDoc.hooks === undefined) return;
  if (
    typeof configDoc.hooks !== 'object' ||
    configDoc.hooks === null ||
    Array.isArray(configDoc.hooks)
  ) {
    throw new Error(`Invalid "hooks" field in ${configPath} (expected JSON object).`);
  }
  const hooksRecord = configDoc.hooks as Record<string, unknown>;
  for (const eventName of MANAGED_CLIENT_HOOK_EVENTS) {
    const entries = hooksRecord[eventName];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) {
      throw new Error(`Invalid "hooks.${eventName}" field in ${configPath} (expected JSON array).`);
    }
    for (let i = 0; i < entries.length; i += 1) {
      const group = entries[i];
      if (!group || typeof group !== 'object' || Array.isArray(group)) {
        throw new Error(
          `Invalid "hooks.${eventName}[${i}]" entry in ${configPath} (expected JSON object).`,
        );
      }
      const nestedHooks = (group as { hooks?: unknown }).hooks;
      if (!Array.isArray(nestedHooks)) {
        throw new Error(
          `Invalid "hooks.${eventName}[${i}].hooks" field in ${configPath} (expected JSON array).`,
        );
      }
      for (let j = 0; j < nestedHooks.length; j += 1) {
        validateCommandHandler(
          nestedHooks[j],
          `hooks.${eventName}[${i}].hooks[${j}]`,
          configPath,
        );
      }
    }
  }
}

function validateAntigravityFlatEvent(
  hooksDoc: Record<string, unknown>,
  topKey: string,
  eventKey: string,
  hooksJsonPath: string,
): void {
  const entry = hooksDoc[topKey];
  if (entry === undefined) return;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Invalid "${topKey}" field in ${hooksJsonPath} (expected JSON object).`);
  }
  const handlers = (entry as Record<string, unknown>)[eventKey];
  if (handlers === undefined) return;
  if (!Array.isArray(handlers)) {
    throw new Error(
      `Invalid "${topKey}.${eventKey}" field in ${hooksJsonPath} (expected JSON array).`,
    );
  }
  for (let i = 0; i < handlers.length; i += 1) {
    validateCommandHandler(handlers[i], `${topKey}.${eventKey}[${i}]`, hooksJsonPath);
  }
}

function validateAntigravityGroupedEvent(
  hooksDoc: Record<string, unknown>,
  topKey: string,
  eventKey: string,
  hooksJsonPath: string,
): void {
  const entry = hooksDoc[topKey];
  if (entry === undefined) return;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Invalid "${topKey}" field in ${hooksJsonPath} (expected JSON object).`);
  }
  const groups = (entry as Record<string, unknown>)[eventKey];
  if (groups === undefined) return;
  if (!Array.isArray(groups)) {
    throw new Error(
      `Invalid "${topKey}.${eventKey}" field in ${hooksJsonPath} (expected JSON array).`,
    );
  }
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (!group || typeof group !== 'object' || Array.isArray(group)) {
      throw new Error(
        `Invalid "${topKey}.${eventKey}[${i}]" entry in ${hooksJsonPath} (expected JSON object).`,
      );
    }
    const nestedHooks = (group as { hooks?: unknown }).hooks;
    if (!Array.isArray(nestedHooks)) {
      throw new Error(
        `Invalid "${topKey}.${eventKey}[${i}].hooks" field in ${hooksJsonPath} (expected JSON array).`,
      );
    }
    for (let j = 0; j < nestedHooks.length; j += 1) {
      validateCommandHandler(
        nestedHooks[j],
        `${topKey}.${eventKey}[${i}].hooks[${j}]`,
        hooksJsonPath,
      );
    }
  }
}

function validateAntigravityHooksDoc(
  hooksDoc: Record<string, unknown>,
  hooksJsonPath: string,
): void {
  validateAntigravityFlatEvent(hooksDoc, 'pharos-session-orient', 'SessionStart', hooksJsonPath);
  validateAntigravityFlatEvent(hooksDoc, 'pharos-turn-cue', 'PreInvocation', hooksJsonPath);
  validateAntigravityGroupedEvent(hooksDoc, 'pharos-pretool-guard', 'PreToolUse', hooksJsonPath);
  validateAntigravityGroupedEvent(hooksDoc, 'pharos-report-nudge', 'PostToolUse', hooksJsonPath);
  validateAntigravityFlatEvent(hooksDoc, 'pharos-delivery-guard', 'Stop', hooksJsonPath);
}

function prevalidateClientHooks(
  client: HookEventClient,
  userHome: string,
  opts: { includeHook: boolean; uninstall: boolean },
): { configWillChange: boolean; configPath: string } {
  const { hooksDir, configPath } = getClientHookTarget(client, userHome);
  assertDirectoryOrAbsent(hooksDir, userHome);
  const scriptStates = CLIENT_HOOK_SPECS.map((spec) => {
    const scriptPath = join(hooksDir, spec.filename);
    assertReadableRegularFileOrAbsent(scriptPath, userHome);
    const exists = pathExistsNoFollow(scriptPath);
    const raw = exists ? readNonSymlinkTextFile(scriptPath, userHome) : '';
    const managed = !exists || hasManagedHookMarker(raw);
    return { spec, scriptPath, exists, raw, managed };
  });

  if (opts.includeHook && !opts.uninstall) {
    const needsAnyScriptWrite = scriptStates.some(
      (s) => !s.exists || (s.managed && s.raw !== s.spec.source[client]),
    );
    if (needsAnyScriptWrite) {
      assertDeepestExistingAncestorWritable(hooksDir, userHome);
    }
  } else {
    const managedExisting = scriptStates.filter((s) => s.exists && s.managed);
    if (managedExisting.length > 0) {
      assertWritableDirectory(hooksDir, userHome);
    }
    if (
      pathExistsNoFollow(hooksDir) &&
      dirWouldBeEmptyAfterDeleting(
        hooksDir,
        new Set(managedExisting.map((s) => resolve(s.scriptPath))),
        new Set(),
        userHome,
      )
    ) {
      assertWritableDirectory(dirname(hooksDir), userHome);
    }
  }

  assertRegularFileOrAbsent(configPath, userHome);
  const configDoc = safeParseJsonConfig(configPath, userHome);
  assertValidPreservingBackupTarget(configPath, userHome);
  validateClientHooksDoc(configDoc, configPath);

  const hooksObj =
    configDoc.hooks && typeof configDoc.hooks === 'object' && !Array.isArray(configDoc.hooks)
      ? (configDoc.hooks as Record<string, unknown>)
      : {};

  let configWillChange = false;
  for (const state of scriptStates) {
    if (!state.managed) continue;
    const rawList = hooksObj[state.spec.event];
    const existingList = Array.isArray(rawList) ? rawList : [];
    const stripped = stripPharosClaudeSessionHooks(existingList, state.scriptPath);
    if (opts.includeHook && !opts.uninstall) {
      const desiredEntry = buildDesiredClientHookEntry(client, state.spec, state.scriptPath);
      const alreadyCanonical =
        stripped.removedCount === 1 &&
        existingList.length === stripped.entries.length + 1 &&
        existingList.some((e) => JSON.stringify(e) === JSON.stringify(desiredEntry));
      if (!alreadyCanonical) {
        configWillChange = true;
      }
    } else if (stripped.removedCount > 0) {
      configWillChange = true;
    }
  }
  return { configWillChange, configPath };
}

function prevalidateTargets(
  userHome: string,
  targetClients: readonly SupportedAgentClient[],
  options: {
    projectId?: string;
    projectDir?: string;
    url?: string;
    token?: string;
    skillSourceDir?: string;
    includeHook: boolean;
    removeSharedSkillOnUninstall: boolean;
    uninstall: boolean;
  },
): void {
  // Validate JSON configs, file/dir types, symlink safety, backup targets, credential transport,
  // project IDs, and managed-marker integrity up front so a broken or unsafe target never leaves
  // earlier clients partially mutated (and dry-run surfaces errors identically to live runs).
  if (options.projectId !== undefined && !options.uninstall) {
    validateWorkspaceProjectId(options.projectId);
  }

  if (!options.uninstall) {
    for (const client of targetClients) {
      if (client === 'antigravity') {
        const pluginDir = join(userHome, '.gemini', 'config', 'plugins', 'pharos');
        assertDirectoryOrAbsent(pluginDir, userHome);
        const pluginExisted = pathExistsNoFollow(pluginDir);
        const willManagePlugin =
          !pluginExisted ||
          isPharosManagedDir(pluginDir, userHome) ||
          containsOnlyPharosBackups(pluginDir, userHome);
        if (willManagePlugin) {
          assertDeepestExistingAncestorWritable(pluginDir, userHome);
          assertRegularFileOrAbsent(join(pluginDir, MANAGED_SKILL_MARKER), userHome);
          assertRegularFileOrAbsent(join(pluginDir, 'plugin.json'), userHome);
          const rulesDir = join(pluginDir, 'rules');
          assertDirectoryOrAbsent(rulesDir, userHome);
          assertDeepestExistingAncestorWritable(rulesDir, userHome);
          assertRegularFileOrAbsent(join(rulesDir, 'AGENTS.md'), userHome);
          assertDirectoryOrAbsent(join(pluginDir, 'skills'), userHome);
          assertSkillDirPrevalidated(
            join(pluginDir, 'skills', 'pharos-reporter'),
            userHome,
            options.skillSourceDir,
          );
          const agyHooksDir = join(pluginDir, 'hooks');
          assertDirectoryOrAbsent(agyHooksDir, userHome);
          const agySpecs: Array<{
            path: string;
            kind: 'session' | 'turnCue' | 'preTool' | 'nudge' | 'stop';
            desired: string;
          }> = [
            { path: join(agyHooksDir, 'session-orient.mjs'), kind: 'session', desired: ANTIGRAVITY_SESSION_ORIENT_HOOK },
            { path: join(agyHooksDir, 'turn-cue.mjs'), kind: 'turnCue', desired: ANTIGRAVITY_TURN_CUE_HOOK },
            { path: join(agyHooksDir, 'pretool-guard.mjs'), kind: 'preTool', desired: ANTIGRAVITY_PRETOOL_GUARD_HOOK },
            { path: join(agyHooksDir, 'report-nudge.mjs'), kind: 'nudge', desired: ANTIGRAVITY_REPORT_NUDGE_HOOK },
            { path: join(agyHooksDir, 'delivery-guard.mjs'), kind: 'stop', desired: ANTIGRAVITY_DELIVERY_GUARD_HOOK },
          ];
          const agyStates = agySpecs.map((s) => {
            assertReadableRegularFileOrAbsent(s.path, userHome);
            const exists = pathExistsNoFollow(s.path);
            const managed = !exists || isManagedAntigravityHookScript(s.path, userHome, s.kind);
            return { ...s, exists, managed };
          });
          if (options.includeHook) {
            const needsAnyWrite = agyStates.some(
              (s) =>
                !s.exists ||
                (s.managed && readNonSymlinkTextFile(s.path, userHome) !== s.desired),
            );
            if (needsAnyWrite) {
              assertDeepestExistingAncestorWritable(agyHooksDir, userHome);
            }
          } else if (agyStates.some((s) => s.exists && s.managed)) {
            assertWritableDirectory(agyHooksDir, userHome);
          }
          const hooksJsonPath = join(pluginDir, 'hooks.json');
          assertReadableRegularFileOrAbsent(hooksJsonPath, userHome);
          const hooksDoc = safeParseJsonConfig(hooksJsonPath, userHome);
          validateAntigravityHooksDoc(hooksDoc, hooksJsonPath);
          assertValidPreservingBackupTarget(hooksJsonPath, userHome);
        }
        const mcpPath = join(userHome, '.gemini', 'config', 'mcp_config.json');
        assertReadableRegularFileOrAbsent(mcpPath, userHome);
        const doc = safeParseJsonConfig(mcpPath, userHome);
        assertValidBackupTarget(mcpPath, userHome);
        prevalidateJsonMcpCredTransport(doc, options);
      } else if (client === 'claude') {
        assertSkillDirPrevalidated(
          join(userHome, '.claude', 'skills', 'pharos-reporter'),
          userHome,
          options.skillSourceDir,
        );
        const claudeJson = join(userHome, '.claude.json');
        assertRegularFileOrAbsent(claudeJson, userHome);
        const doc = safeParseJsonConfig(claudeJson, userHome);
        assertValidBackupTarget(claudeJson, userHome);
        prevalidateJsonMcpCredTransport(doc, options);
        const claudeHookPre = prevalidateClientHooks('claude', userHome, {
          includeHook: options.includeHook,
          uninstall: false,
        });
        const claudeMd = join(userHome, '.claude', 'CLAUDE.md');
        assertRegularFileOrAbsent(claudeMd, userHome);
        assertValidBackupTarget(claudeMd, userHome);
        const claudeMdRaw = pathExistsNoFollow(claudeMd)
          ? readNonSymlinkTextFile(claudeMd, userHome)
          : '';
        const claudeMdMerged = upsertManagedBlock(
          claudeMdRaw,
          RULE_BEGIN,
          RULE_END,
          PHAROS_AGENT_RULES,
          claudeMd,
        );
        if (claudeHookPre.configWillChange || claudeMdMerged.changed) {
          assertDeepestExistingAncestorWritable(dirname(claudeHookPre.configPath), userHome);
        }
      } else if (client === 'codex') {
        assertSkillDirPrevalidated(
          join(userHome, '.agents', 'skills', 'pharos-reporter'),
          userHome,
          options.skillSourceDir,
        );
        const codexHookPre = prevalidateClientHooks('codex', userHome, {
          includeHook: options.includeHook,
          uninstall: false,
        });
        const agentsMd = join(userHome, '.codex', 'AGENTS.md');
        assertRegularFileOrAbsent(agentsMd, userHome);
        assertValidBackupTarget(agentsMd, userHome);
        const codexAgentsRaw = pathExistsNoFollow(agentsMd)
          ? readNonSymlinkTextFile(agentsMd, userHome)
          : '';
        const codexAgentsMerged = upsertManagedBlock(
          codexAgentsRaw,
          RULE_BEGIN,
          RULE_END,
          PHAROS_AGENT_RULES,
          agentsMd,
        );
        if (codexHookPre.configWillChange || codexAgentsMerged.changed) {
          assertDeepestExistingAncestorWritable(dirname(agentsMd), userHome);
        }
        const tomlPath = join(userHome, '.codex', 'config.toml');
        assertRegularFileOrAbsent(tomlPath, userHome);
        assertValidBackupTarget(tomlPath, userHome);
        if (pathExistsNoFollow(tomlPath)) {
          const rawToml = readNonSymlinkTextFile(tomlPath, userHome);
          upsertManagedBlock(rawToml, CODEX_MCP_BEGIN, CODEX_MCP_END, '', tomlPath);
          if (rawToml.includes(CODEX_MCP_BEGIN)) {
            const start = rawToml.indexOf(CODEX_MCP_BEGIN);
            const end = rawToml.indexOf(CODEX_MCP_END);
            const slice = end > start ? rawToml.slice(start, end) : '';
            const existingUrl = slice.match(/^\s*url\s*=\s*"([^"]+)"/m)?.[1] ?? DEFAULT_MCP_URL;
            const targetUrl = options.url ? validateMcpUrl(options.url) : existingUrl;
            if (options.token) {
              assertSafeCredentialUrl(targetUrl);
            } else if (options.url) {
              const existingOrigin = extractUrlOrigin(existingUrl);
              const targetOrigin = extractUrlOrigin(targetUrl);
              const hasExistingCreds = Boolean(
                /^\s*Authorization\s*=\s*"[^"]+"/m.test(slice) ||
                  /^\s*bearer_token_env_var\s*=\s*"[^"]+"/m.test(slice),
              );
              if (existingOrigin && targetOrigin && existingOrigin === targetOrigin && hasExistingCreds) {
                assertSafeCredentialUrl(targetUrl);
              }
            }
          }
        }
      } else if (client === 'cursor') {
        assertSkillDirPrevalidated(
          join(userHome, '.agents', 'skills', 'pharos-reporter'),
          userHome,
          options.skillSourceDir,
        );
        const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
        assertReadableRegularFileOrAbsent(rulePath, userHome);
        assertValidBackupTarget(rulePath, userHome);
        if (!pathExistsNoFollow(rulePath) || readNonSymlinkTextFile(rulePath, userHome) !== CURSOR_RULE_MDC) {
          assertDeepestExistingAncestorWritable(dirname(rulePath), userHome);
        }
        const mcpPath = join(userHome, '.cursor', 'mcp.json');
        assertReadableRegularFileOrAbsent(mcpPath, userHome);
        const doc = safeParseJsonConfig(mcpPath, userHome);
        assertValidBackupTarget(mcpPath, userHome);
        prevalidateJsonMcpCredTransport(doc, options);
      }
    }
  } else {
    for (const client of targetClients) {
      if (client === 'antigravity') {
        const pluginDir = join(userHome, '.gemini', 'config', 'plugins', 'pharos');
        assertDirectoryOrAbsent(pluginDir, userHome);
        if (pathExistsNoFollow(pluginDir) && isPharosManagedDir(pluginDir, userHome)) {
          assertWritableDirectory(pluginDir, userHome);
          assertRegularFileOrAbsent(join(pluginDir, 'plugin.json'), userHome);
          const rulesDir = join(pluginDir, 'rules');
          const rulesFile = join(rulesDir, 'AGENTS.md');
          assertDirectoryOrAbsent(rulesDir, userHome);
          assertRegularFileOrAbsent(rulesFile, userHome);
          if (pathExistsNoFollow(rulesFile)) {
            assertWritableDirectory(rulesDir, userHome);
          }
          assertDirectoryOrAbsent(join(pluginDir, 'skills'), userHome);
          const skillPlan = assertSkillDirPrevalidated(
            join(pluginDir, 'skills', 'pharos-reporter'),
            userHome,
            undefined,
            options.skillSourceDir,
          );
          const agyHooksDir = join(pluginDir, 'hooks');
          assertDirectoryOrAbsent(agyHooksDir, userHome);
          const agyUninstallChecks: Array<{
            path: string;
            kind: 'session' | 'turnCue' | 'preTool' | 'nudge' | 'stop';
          }> = [
            { path: join(agyHooksDir, 'session-orient.mjs'), kind: 'session' },
            { path: join(agyHooksDir, 'turn-cue.mjs'), kind: 'turnCue' },
            { path: join(agyHooksDir, 'pretool-guard.mjs'), kind: 'preTool' },
            { path: join(agyHooksDir, 'report-nudge.mjs'), kind: 'nudge' },
            { path: join(agyHooksDir, 'delivery-guard.mjs'), kind: 'stop' },
          ];
          let hasManagedAgyScript = false;
          for (const check of agyUninstallChecks) {
            assertReadableRegularFileOrAbsent(check.path, userHome);
            if (
              pathExistsNoFollow(check.path) &&
              isManagedAntigravityHookScript(check.path, userHome, check.kind)
            ) {
              hasManagedAgyScript = true;
            }
          }
          if (hasManagedAgyScript) {
            assertWritableDirectory(agyHooksDir, userHome);
          }
          const hooksJsonPath = join(pluginDir, 'hooks.json');
          assertReadableRegularFileOrAbsent(hooksJsonPath, userHome);
          const hooksDoc = safeParseJsonConfig(hooksJsonPath, userHome);
          validateAntigravityHooksDoc(hooksDoc, hooksJsonPath);
          assertValidPreservingBackupTarget(hooksJsonPath, userHome);

          // Only require a writable plugins/ parent directory when uninstall will actually remove pharos/.
          const hookDryPlan = syncAntigravityHooks(
            pluginDir,
            userHome,
            { includeHook: false, dryRun: true, uninstall: true },
            [],
          );
          const keepParentMarker = skillPlan?.inventoryFailed ?? false;
          const plannedPluginDeleted = new Set<string>([
            ...hookDryPlan.plannedDeletedPaths,
            ...(skillPlan?.plannedDeletedPaths ?? []),
            resolve(rulesFile),
            resolve(join(pluginDir, 'plugin.json')),
            ...(!keepParentMarker ? [resolve(join(pluginDir, MANAGED_SKILL_MARKER))] : []),
          ]);
          const prunablePluginDirs = new Set<string>([
            ...(skillPlan?.dirsToPrune ?? []),
            resolve(join(pluginDir, 'skills', 'pharos-reporter')),
            resolve(join(pluginDir, 'skills')),
            resolve(rulesDir),
            resolve(agyHooksDir),
          ]);
          const willRemovePluginDir =
            !keepParentMarker &&
            !hookDryPlan.keepsNonEmptyFiles &&
            (skillPlan?.willRemoveDir ?? true) &&
            dirWouldBeEmptyAfterDeleting(pluginDir, plannedPluginDeleted, prunablePluginDirs, userHome);
          if (willRemovePluginDir) {
            assertWritableDirectory(dirname(pluginDir), userHome);
          }
        }
      } else if (client === 'claude') {
        assertSkillDirPrevalidated(
          join(userHome, '.claude', 'skills', 'pharos-reporter'),
          userHome,
          undefined,
          options.skillSourceDir,
        );
        const claudeHookPre = prevalidateClientHooks('claude', userHome, {
          includeHook: false,
          uninstall: true,
        });
        const claudeMd = join(userHome, '.claude', 'CLAUDE.md');
        assertRegularFileOrAbsent(claudeMd, userHome);
        const claudeMdRemoved = pathExistsNoFollow(claudeMd)
          ? removeManagedBlock(
              readNonSymlinkTextFile(claudeMd, userHome),
              RULE_BEGIN,
              RULE_END,
              claudeMd,
            ).removed
          : false;
        if (claudeHookPre.configWillChange || claudeMdRemoved) {
          assertWritableDirectory(dirname(claudeHookPre.configPath), userHome);
        }
      } else if (client === 'codex') {
        if (options.removeSharedSkillOnUninstall) {
          assertSkillDirPrevalidated(
            join(userHome, '.agents', 'skills', 'pharos-reporter'),
            userHome,
            undefined,
            options.skillSourceDir,
          );
        }
        const codexHookPre = prevalidateClientHooks('codex', userHome, {
          includeHook: false,
          uninstall: true,
        });
        const agentsMd = join(userHome, '.codex', 'AGENTS.md');
        assertRegularFileOrAbsent(agentsMd, userHome);
        const codexAgentsRemoved = pathExistsNoFollow(agentsMd)
          ? removeManagedBlock(
              readNonSymlinkTextFile(agentsMd, userHome),
              RULE_BEGIN,
              RULE_END,
              agentsMd,
            ).removed
          : false;
        if (codexHookPre.configWillChange || codexAgentsRemoved) {
          assertWritableDirectory(dirname(agentsMd), userHome);
        }
      } else if (client === 'cursor') {
        const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
        assertRegularFileOrAbsent(rulePath, userHome);
        assertValidBackupTarget(rulePath, userHome);
        if (pathExistsNoFollow(rulePath)) {
          assertWritableDirectory(dirname(rulePath), userHome);
        }
        if (options.removeSharedSkillOnUninstall) {
          assertSkillDirPrevalidated(
            join(userHome, '.agents', 'skills', 'pharos-reporter'),
            userHome,
            undefined,
            options.skillSourceDir,
          );
        }
      }
    }
  }

  if (options.projectId) {
    const projectDir = resolve(options.projectDir ?? process.cwd());
    const agentsPath = join(projectDir, 'AGENTS.md');
    assertRegularFileOrAbsent(agentsPath, projectDir);
    assertValidBackupTarget(agentsPath, projectDir);
    if (pathExistsNoFollow(agentsPath)) {
      const raw = readNonSymlinkTextFile(agentsPath, projectDir);
      if (options.uninstall) {
        removeManagedBlock(raw, PROJECT_BEGIN, PROJECT_END, agentsPath);
      } else {
        upsertManagedBlock(raw, PROJECT_BEGIN, PROJECT_END, '', agentsPath);
      }
    }
  }
}

const ANTIGRAVITY_SESSION_HANDLER = {
  type: 'command',
  command: 'node ./hooks/session-orient.mjs',
  timeout: 5,
};

const ANTIGRAVITY_TURN_CUE_HANDLER = {
  type: 'command',
  command: 'node ./hooks/turn-cue.mjs',
  timeout: 5,
};

const ANTIGRAVITY_PRETOOL_GUARD_HANDLER = {
  type: 'command',
  command: 'node ./hooks/pretool-guard.mjs',
  timeout: 5,
};

const ANTIGRAVITY_PRETOOL_GUARD_MATCHER_GROUP = {
  matcher: 'write_file|run_command',
  hooks: [ANTIGRAVITY_PRETOOL_GUARD_HANDLER],
};

const ANTIGRAVITY_NUDGE_HANDLER = {
  type: 'command',
  command: 'node ./hooks/report-nudge.mjs',
  timeout: 5,
};

const ANTIGRAVITY_NUDGE_MATCHER_GROUP = {
  matcher: 'write_file',
  hooks: [ANTIGRAVITY_NUDGE_HANDLER],
};

const ANTIGRAVITY_DELIVERY_GUARD_HANDLER = {
  type: 'command',
  command: 'node ./hooks/delivery-guard.mjs',
  timeout: 5,
};

const STOCK_ANTIGRAVITY_HOOKS_JSON_V2 = `${JSON.stringify(
  {
    'pharos-session-orient': {
      SessionStart: [ANTIGRAVITY_SESSION_HANDLER],
    },
    'pharos-report-nudge': {
      PostToolUse: [ANTIGRAVITY_NUDGE_MATCHER_GROUP],
    },
  },
  null,
  2,
)}\n`;

const STOCK_ANTIGRAVITY_HOOKS_JSON_V3 = `${JSON.stringify(
  {
    'pharos-session-orient': {
      SessionStart: [ANTIGRAVITY_SESSION_HANDLER],
    },
    'pharos-report-nudge': {
      PostToolUse: [ANTIGRAVITY_NUDGE_MATCHER_GROUP],
    },
    'pharos-delivery-guard': {
      Stop: [ANTIGRAVITY_DELIVERY_GUARD_HANDLER],
    },
  },
  null,
  2,
)}\n`;

const STOCK_ANTIGRAVITY_HOOKS_JSON = `${JSON.stringify(
  {
    'pharos-session-orient': {
      SessionStart: [ANTIGRAVITY_SESSION_HANDLER],
    },
    'pharos-turn-cue': {
      PreInvocation: [ANTIGRAVITY_TURN_CUE_HANDLER],
    },
    'pharos-pretool-guard': {
      PreToolUse: [ANTIGRAVITY_PRETOOL_GUARD_MATCHER_GROUP],
    },
    'pharos-report-nudge': {
      PostToolUse: [ANTIGRAVITY_NUDGE_MATCHER_GROUP],
    },
    'pharos-delivery-guard': {
      Stop: [ANTIGRAVITY_DELIVERY_GUARD_HANDLER],
    },
  },
  null,
  2,
)}\n`;

function isPharosAntigravityCommandHandler(item: unknown, expectedCommand: string): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const rec = item as { type?: unknown; command?: unknown };
  return rec.type === 'command' && rec.command === expectedCommand;
}

function isPharosAntigravitySessionHandler(item: unknown): boolean {
  return isPharosAntigravityCommandHandler(item, ANTIGRAVITY_SESSION_HANDLER.command);
}

function isPharosAntigravityTurnCueHandler(item: unknown): boolean {
  return isPharosAntigravityCommandHandler(item, ANTIGRAVITY_TURN_CUE_HANDLER.command);
}

function isPharosAntigravityPreToolGuardHandler(item: unknown): boolean {
  return isPharosAntigravityCommandHandler(item, ANTIGRAVITY_PRETOOL_GUARD_HANDLER.command);
}

function isPharosAntigravityNudgeHandler(item: unknown): boolean {
  return isPharosAntigravityCommandHandler(item, ANTIGRAVITY_NUDGE_HANDLER.command);
}

function isPharosAntigravityDeliveryGuardHandler(item: unknown): boolean {
  return isPharosAntigravityCommandHandler(item, ANTIGRAVITY_DELIVERY_GUARD_HANDLER.command);
}

function stripAntigravityHandlerFromGroups(
  groups: readonly unknown[],
  predicate: (item: unknown) => boolean,
): {
  groups: unknown[];
  removedCount: number;
} {
  let removedCount = 0;
  const out: unknown[] = [];
  for (const group of groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) {
      out.push(group);
      continue;
    }
    const hooks = (group as { hooks?: unknown }).hooks;
    if (!Array.isArray(hooks)) {
      out.push(group);
      continue;
    }
    const kept = hooks.filter((h) => !predicate(h));
    const delta = hooks.length - kept.length;
    if (delta > 0) {
      removedCount += delta;
      if (kept.length > 0) {
        out.push({ ...(group as Record<string, unknown>), hooks: kept });
      }
      continue;
    }
    out.push(group);
  }
  return { groups: out, removedCount };
}

function upsertAntigravityFlatEvent(
  nextDoc: Record<string, unknown>,
  topKey: string,
  eventKey: string,
  canonicalHandler: Record<string, unknown>,
  predicate: (item: unknown) => boolean,
): void {
  const existingEntry =
    nextDoc[topKey] && typeof nextDoc[topKey] === 'object' && !Array.isArray(nextDoc[topKey])
      ? { ...(nextDoc[topKey] as Record<string, unknown>) }
      : {};
  const existingHandlers = Array.isArray(existingEntry[eventKey])
    ? [...(existingEntry[eventKey] as unknown[])]
    : [];
  const nonPharosHandlers = existingHandlers.filter((h) => !predicate(h));
  const pharosCount = existingHandlers.length - nonPharosHandlers.length;
  const alreadyCanonical =
    pharosCount === 1 &&
    existingHandlers.some((h) => JSON.stringify(h) === JSON.stringify(canonicalHandler));
  existingEntry[eventKey] = alreadyCanonical
    ? existingHandlers
    : [...nonPharosHandlers, canonicalHandler];
  nextDoc[topKey] = existingEntry;
}

function upsertAntigravityGroupedEvent(
  nextDoc: Record<string, unknown>,
  topKey: string,
  eventKey: string,
  canonicalGroup: Record<string, unknown>,
  predicate: (item: unknown) => boolean,
): void {
  const existingEntry =
    nextDoc[topKey] && typeof nextDoc[topKey] === 'object' && !Array.isArray(nextDoc[topKey])
      ? { ...(nextDoc[topKey] as Record<string, unknown>) }
      : {};
  const existingGroups = Array.isArray(existingEntry[eventKey])
    ? [...(existingEntry[eventKey] as unknown[])]
    : [];
  const stripped = stripAntigravityHandlerFromGroups(existingGroups, predicate);
  const alreadyCanonical =
    stripped.removedCount === 1 &&
    existingGroups.length === stripped.groups.length + 1 &&
    existingGroups.some((g) => JSON.stringify(g) === JSON.stringify(canonicalGroup));
  existingEntry[eventKey] = alreadyCanonical
    ? existingGroups
    : [...stripped.groups, canonicalGroup];
  nextDoc[topKey] = existingEntry;
}

function stripAntigravityFlatEvent(
  nextDoc: Record<string, unknown>,
  topKey: string,
  eventKey: string,
  predicate: (item: unknown) => boolean,
): boolean {
  if (!nextDoc[topKey] || typeof nextDoc[topKey] !== 'object' || Array.isArray(nextDoc[topKey])) {
    return false;
  }
  const entryObj = { ...(nextDoc[topKey] as Record<string, unknown>) };
  if (!Array.isArray(entryObj[eventKey])) return false;
  const handlers = entryObj[eventKey] as unknown[];
  const kept = handlers.filter((h) => !predicate(h));
  if (kept.length === handlers.length) return false;
  if (kept.length > 0) entryObj[eventKey] = kept;
  else delete entryObj[eventKey];
  if (Object.keys(entryObj).length > 0) nextDoc[topKey] = entryObj;
  else delete nextDoc[topKey];
  return true;
}

function stripAntigravityGroupedEvent(
  nextDoc: Record<string, unknown>,
  topKey: string,
  eventKey: string,
  predicate: (item: unknown) => boolean,
): boolean {
  if (!nextDoc[topKey] || typeof nextDoc[topKey] !== 'object' || Array.isArray(nextDoc[topKey])) {
    return false;
  }
  const entryObj = { ...(nextDoc[topKey] as Record<string, unknown>) };
  if (!Array.isArray(entryObj[eventKey])) return false;
  const stripped = stripAntigravityHandlerFromGroups(entryObj[eventKey] as unknown[], predicate);
  if (stripped.removedCount === 0) return false;
  if (stripped.groups.length > 0) entryObj[eventKey] = stripped.groups;
  else delete entryObj[eventKey];
  if (Object.keys(entryObj).length > 0) nextDoc[topKey] = entryObj;
  else delete nextDoc[topKey];
  return true;
}

function syncAntigravityHooks(
  pluginDir: string,
  userHome: string,
  opts: { includeHook: boolean; dryRun: boolean; uninstall?: boolean },
  actions: SetupActionRecord[],
): { plannedDeletedPaths: string[]; keepsNonEmptyFiles: boolean } {
  const hooksJsonPath = join(pluginDir, 'hooks.json');
  const hooksDir = join(pluginDir, 'hooks');
  assertRegularFileOrAbsent(hooksJsonPath, userHome);
  assertDirectoryOrAbsent(hooksDir, userHome);

  const specs: Array<{
    kind: 'session' | 'turnCue' | 'preTool' | 'nudge' | 'stop';
    path: string;
    content: string;
    label: string;
    createDetail: string;
    updateDetail: string;
    topKey: string;
    eventKey: string;
    grouped: boolean;
    canonical: Record<string, unknown>;
    predicate: (item: unknown) => boolean;
  }> = [
    {
      kind: 'session',
      path: join(hooksDir, 'session-orient.mjs'),
      content: ANTIGRAVITY_SESSION_ORIENT_HOOK,
      label: 'SessionStart',
      createDetail: 'lightweight SessionStart hook to orient Antigravity toward Pharos',
      updateDetail: 'updated Antigravity SessionStart orientation hook',
      topKey: 'pharos-session-orient',
      eventKey: 'SessionStart',
      grouped: false,
      canonical: ANTIGRAVITY_SESSION_HANDLER,
      predicate: isPharosAntigravitySessionHandler,
    },
    {
      kind: 'turnCue',
      path: join(hooksDir, 'turn-cue.mjs'),
      content: ANTIGRAVITY_TURN_CUE_HOOK,
      label: 'PreInvocation',
      createDetail: 'per-turn PreInvocation hook to pin Pharos workspace project',
      updateDetail: 'updated Antigravity PreInvocation turn-cue hook',
      topKey: 'pharos-turn-cue',
      eventKey: 'PreInvocation',
      grouped: false,
      canonical: ANTIGRAVITY_TURN_CUE_HANDLER,
      predicate: isPharosAntigravityTurnCueHandler,
    },
    {
      kind: 'preTool',
      path: join(hooksDir, 'pretool-guard.mjs'),
      content: ANTIGRAVITY_PRETOOL_GUARD_HOOK,
      label: 'PreToolUse',
      createDetail: 'PreToolUse hard-deny guard blocking stray local report/HTML/artifact writes',
      updateDetail: 'updated Antigravity PreToolUse deliverable-guard hook',
      topKey: 'pharos-pretool-guard',
      eventKey: 'PreToolUse',
      grouped: true,
      canonical: ANTIGRAVITY_PRETOOL_GUARD_MATCHER_GROUP,
      predicate: isPharosAntigravityPreToolGuardHandler,
    },
    {
      kind: 'nudge',
      path: join(hooksDir, 'report-nudge.mjs'),
      content: ANTIGRAVITY_REPORT_NUDGE_HOOK,
      label: 'PostToolUse',
      createDetail: 'lightweight PostToolUse report-nudge hook for Antigravity',
      updateDetail: 'updated Antigravity PostToolUse report-nudge hook',
      topKey: 'pharos-report-nudge',
      eventKey: 'PostToolUse',
      grouped: true,
      canonical: ANTIGRAVITY_NUDGE_MATCHER_GROUP,
      predicate: isPharosAntigravityNudgeHandler,
    },
    {
      kind: 'stop',
      path: join(hooksDir, 'delivery-guard.mjs'),
      content: ANTIGRAVITY_DELIVERY_GUARD_HOOK,
      label: 'Stop',
      createDetail: 'lightweight Stop delivery-guard hook to route reports and decisions to Pharos',
      updateDetail: 'updated Antigravity Stop delivery-guard hook',
      topKey: 'pharos-delivery-guard',
      eventKey: 'Stop',
      grouped: false,
      canonical: ANTIGRAVITY_DELIVERY_GUARD_HANDLER,
      predicate: isPharosAntigravityDeliveryGuardHandler,
    },
  ];

  const states = specs.map((spec) => {
    assertRegularFileOrAbsent(spec.path, userHome);
    const existed = pathExistsNoFollow(spec.path);
    const managed = !existed || isManagedAntigravityHookScript(spec.path, userHome, spec.kind);
    return { ...spec, existed, managed };
  });

  if (opts.includeHook && !opts.uninstall) {
    const writtenScripts: Array<{ path: string; prev: FileSnapshot | null }> = [];
    const restoreScriptsOnFailure = () => {
      if (opts.dryRun) return;
      for (const item of writtenScripts) {
        try {
          restoreFileSnapshot(item.path, item.prev, userHome);
        } catch {
          /* ignore secondary rollback error */
        }
      }
    };

    try {
      for (const state of states) {
        if (!state.managed) {
          actions.push({
            client: 'antigravity',
            action: 'preserve',
            path: state.path,
            detail: `kept user-customized Antigravity ${state.label} hook (no managed marker)`,
          });
          continue;
        }
        const prev = state.existed ? captureFileSnapshot(state.path, userHome) : null;
        if (prev?.content !== state.content) {
          writeAtomicTextFile(state.path, state.content, opts.dryRun, {
            mode: 0o755,
            boundaryDir: userHome,
          });
          writtenScripts.push({ path: state.path, prev });
          actions.push({
            client: 'antigravity',
            action: prev === null ? 'create' : 'update',
            path: state.path,
            detail: prev === null ? state.createDetail : state.updateDetail,
          });
        }
      }

      const hooksJsonExisted = pathExistsNoFollow(hooksJsonPath);
      const existingRaw = hooksJsonExisted ? readNonSymlinkTextFile(hooksJsonPath, userHome) : '';
      const hooksDoc = safeParseJsonConfig(hooksJsonPath, userHome);
      validateAntigravityHooksDoc(hooksDoc, hooksJsonPath);
      const nextDoc: Record<string, unknown> = { ...hooksDoc };

      for (const state of states) {
        if (!state.managed) continue;
        if (state.grouped) {
          upsertAntigravityGroupedEvent(
            nextDoc,
            state.topKey,
            state.eventKey,
            state.canonical,
            state.predicate,
          );
        } else {
          upsertAntigravityFlatEvent(
            nextDoc,
            state.topKey,
            state.eventKey,
            state.canonical,
            state.predicate,
          );
        }
      }

      const nextSerialized = `${JSON.stringify(nextDoc, null, 2)}\n`;
      if (existingRaw === nextSerialized) {
        actions.push({
          client: 'antigravity',
          action: 'preserve',
          path: hooksJsonPath,
          detail: 'Antigravity hooks.json already up to date',
        });
      } else {
        writeAtomicTextFile(hooksJsonPath, nextSerialized, opts.dryRun, {
          preserveDistinctBackup: hooksJsonExisted,
          boundaryDir: userHome,
        });
        actions.push({
          client: 'antigravity',
          action: hooksJsonExisted ? 'update' : 'create',
          path: hooksJsonPath,
          detail:
            '4-layer Pharos-first hooks (SessionStart, PreInvocation, PreToolUse, PostToolUse, Stop)',
        });
      }
    } catch (err) {
      restoreScriptsOnFailure();
      throw err;
    }
    return { plannedDeletedPaths: [], keepsNonEmptyFiles: true };
  }

  // Cleanup (--no-hook or --uninstall): strip ONLY exact Pharos handlers from hooks.json FIRST,
  // preserving sibling handlers and unrelated keys, then delete ONLY verified managed scripts.
  const hooksJsonSnapshot = captureFileSnapshot(hooksJsonPath, userHome);
  let hooksJsonMutated = false;
  const plannedDeletedPaths: string[] = [];
  let keepsNonEmptyFiles = false;

  if (hooksJsonSnapshot !== null) {
    const hooksDoc = safeParseJsonConfig(hooksJsonPath, userHome);
    validateAntigravityHooksDoc(hooksDoc, hooksJsonPath);
    const nextDoc: Record<string, unknown> = { ...hooksDoc };
    let changed = false;

    for (const state of states) {
      if (!state.managed) continue;
      const didStrip = state.grouped
        ? stripAntigravityGroupedEvent(nextDoc, state.topKey, state.eventKey, state.predicate)
        : stripAntigravityFlatEvent(nextDoc, state.topKey, state.eventKey, state.predicate);
      if (didStrip) changed = true;
    }

    if (changed) {
      if (Object.keys(nextDoc).length > 0) {
        keepsNonEmptyFiles = true;
        writeAtomicTextFile(hooksJsonPath, `${JSON.stringify(nextDoc, null, 2)}\n`, opts.dryRun, {
          preserveDistinctBackup: true,
          boundaryDir: userHome,
        });
        hooksJsonMutated = true;
        actions.push({
          client: 'antigravity',
          action: 'remove',
          path: hooksJsonPath,
          detail: opts.uninstall
            ? 'removed Pharos handlers from hooks.json (custom handlers preserved)'
            : 'removed Pharos hooks from hooks.json (--no-hook; custom hooks preserved)',
        });
      } else {
        // Backup customized hooks.json before removing when content differs from unmodified stock Pharos output.
        if (
          hooksJsonSnapshot.content !== STOCK_ANTIGRAVITY_HOOKS_JSON &&
          hooksJsonSnapshot.content !== STOCK_ANTIGRAVITY_HOOKS_JSON_V3 &&
          hooksJsonSnapshot.content !== STOCK_ANTIGRAVITY_HOOKS_JSON_V2
        ) {
          assertValidPreservingBackupTarget(hooksJsonPath, userHome);
          keepsNonEmptyFiles = true;
          if (!opts.dryRun) createPreservingBackup(hooksJsonPath, userHome);
        }
        plannedDeletedPaths.push(resolve(hooksJsonPath));
        if (!opts.dryRun) rmSync(hooksJsonPath, { force: true });
        hooksJsonMutated = true;
        actions.push({
          client: 'antigravity',
          action: 'remove',
          path: hooksJsonPath,
          detail: opts.uninstall ? 'removed Pharos hooks.json' : 'removed Pharos hooks (--no-hook)',
        });
      }
    } else {
      keepsNonEmptyFiles = true;
    }
  }

  const removedScripts: Array<{ path: string; snapshot: FileSnapshot }> = [];
  try {
    for (const entry of states) {
      if (!entry.existed) continue;
      if (!entry.managed) {
        keepsNonEmptyFiles = true;
        actions.push({
          client: 'antigravity',
          action: 'preserve',
          path: entry.path,
          detail: `kept user-customized Antigravity ${entry.label} hook (no managed marker)`,
        });
        continue;
      }
      plannedDeletedPaths.push(resolve(entry.path));
      const prevSnap = captureFileSnapshot(entry.path, userHome);
      if (!opts.dryRun) {
        rmSync(entry.path, { force: true });
        if (prevSnap !== null) removedScripts.push({ path: entry.path, snapshot: prevSnap });
      }
      if (!hooksJsonMutated) {
        actions.push({
          client: 'antigravity',
          action: 'remove',
          path: entry.path,
          detail: opts.uninstall
            ? `removed Pharos Antigravity ${entry.label} hook`
            : `removed Pharos Antigravity ${entry.label} hook (--no-hook)`,
        });
      }
    }

    // Remove hooks/ directory ONLY if it is now completely empty (never delete unrelated user files).
    if (!opts.dryRun) {
      rmdirIfEmpty(hooksDir, userHome);
    }
  } catch (err) {
    if (!opts.dryRun) {
      for (const item of removedScripts) {
        try {
          restoreFileSnapshot(item.path, item.snapshot, userHome);
        } catch {
          /* ignore secondary rollback error */
        }
      }
      if (hooksJsonMutated && hooksJsonSnapshot !== null) {
        try {
          restoreFileSnapshot(hooksJsonPath, hooksJsonSnapshot, userHome);
        } catch {
          /* ignore secondary rollback error */
        }
      }
    }
    throw err;
  }
  return { plannedDeletedPaths, keepsNonEmptyFiles };
}

function setupAntigravity(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; includeHook: boolean; dryRun: boolean },
  actions: SetupActionRecord[],
): void {
  const configDir = join(userHome, '.gemini', 'config');
  const pluginDir = join(configDir, 'plugins', 'pharos');
  assertNotSymlink(pluginDir, userHome);
  const pluginExisted = pathExistsNoFollow(pluginDir);

  if (
    pluginExisted &&
    !isPharosManagedDir(pluginDir, userHome) &&
    !containsOnlyPharosBackups(pluginDir, userHome)
  ) {
    actions.push({
      client: 'antigravity',
      action: 'preserve',
      path: pluginDir,
      detail:
        'kept user-customized Antigravity Pharos plugin (no .pharos-managed marker; plugin files and hooks left untouched)',
    });
  } else {
    ensureDir(pluginDir, opts.dryRun, userHome);
    writeAtomicTextFile(
      join(pluginDir, MANAGED_SKILL_MARKER),
      'Managed by `pharos setup`. Delete this file if you customize this plugin manually.\n',
      opts.dryRun,
      { boundaryDir: userHome },
    );
    writeAtomicTextFile(
      join(pluginDir, 'plugin.json'),
      `${JSON.stringify(
        {
          name: 'pharos',
          author: 'Pharos',
          homepage: 'https://pharos.zuboto.com',
          repository: 'https://github.com/zuboto-dev/pharos',
        },
        null,
        2,
      )}\n`,
      opts.dryRun,
      { boundaryDir: userHome },
    );
    actions.push({
      client: 'antigravity',
      action: pluginExisted ? 'update' : 'create',
      path: join(pluginDir, 'plugin.json'),
      detail: 'Antigravity global Pharos plugin manifest',
    });

    writeAtomicTextFile(
      join(pluginDir, 'rules', 'AGENTS.md'),
      `${PHAROS_AGENT_RULES}\n`,
      opts.dryRun,
      {
        boundaryDir: userHome,
      },
    );
    actions.push({
      client: 'antigravity',
      action: pluginExisted ? 'update' : 'create',
      path: join(pluginDir, 'rules', 'AGENTS.md'),
      detail: 'always-on Pharos reporting rules across all workspaces',
    });

    syncManagedSkillCopy(
      skillSourceDir,
      join(pluginDir, 'skills', 'pharos-reporter'),
      'antigravity',
      opts.dryRun,
      actions,
      userHome,
    );

    syncAntigravityHooks(
      pluginDir,
      userHome,
      { includeHook: opts.includeHook, dryRun: opts.dryRun },
      actions,
    );
  }

  upsertMcpJsonConfig({
    client: 'antigravity',
    configPath: join(configDir, 'mcp_config.json'),
    boundaryDir: userHome,
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    includeHttpType: false,
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallAntigravity(
  userHome: string,
  dryRun: boolean,
  actions: SetupActionRecord[],
  skillSourceOverride?: string,
): void {
  const configDir = join(userHome, '.gemini', 'config');
  const pluginDir = join(configDir, 'plugins', 'pharos');
  assertDirectoryOrAbsent(pluginDir, userHome);
  if (pathExistsNoFollow(pluginDir)) {
    if (!isPharosManagedDir(pluginDir, userHome)) {
      actions.push({
        client: 'antigravity',
        action: 'preserve',
        path: pluginDir,
        detail: 'kept Antigravity Pharos plugin folder (no .pharos-managed marker)',
      });
    } else {
      // Remove ONLY Pharos-managed hooks, skill, rules, manifest, and marker (never wipe user files or backups).
      const hookCleanup = syncAntigravityHooks(
        pluginDir,
        userHome,
        { includeHook: false, dryRun, uninstall: true },
        actions,
      );
      const skillCleanup = removeManagedSkillDir(
        join(pluginDir, 'skills', 'pharos-reporter'),
        'antigravity',
        dryRun,
        actions,
        'Antigravity pharos-reporter skill',
        userHome,
        skillSourceOverride,
      );
      const rulesPath = join(pluginDir, 'rules', 'AGENTS.md');
      const manifestPath = join(pluginDir, 'plugin.json');
      const markerPath = join(pluginDir, MANAGED_SKILL_MARKER);
      const keepParentMarker = skillCleanup.inventoryFailed;
      const plannedDeleted = new Set<string>([
        ...hookCleanup.plannedDeletedPaths,
        ...skillCleanup.plannedDeletedPaths,
        resolve(rulesPath),
        resolve(manifestPath),
        ...(!keepParentMarker ? [resolve(markerPath)] : []),
      ]);
      const prunablePluginDirs = new Set<string>([
        ...skillCleanup.prunedDirs,
        resolve(join(pluginDir, 'skills', 'pharos-reporter')),
        resolve(join(pluginDir, 'skills')),
        resolve(join(pluginDir, 'rules')),
        resolve(join(pluginDir, 'hooks')),
      ]);

      let removedPluginDir: boolean;
      if (dryRun) {
        removedPluginDir =
          !keepParentMarker &&
          !hookCleanup.keepsNonEmptyFiles &&
          skillCleanup.removedDir &&
          dirWouldBeEmptyAfterDeleting(pluginDir, plannedDeleted, prunablePluginDirs, userHome);
      } else {
        rmdirIfEmpty(join(pluginDir, 'skills'), userHome);
        if (pathExistsNoFollow(rulesPath)) rmSync(rulesPath, { force: true });
        rmdirIfEmpty(join(pluginDir, 'rules'), userHome);
        if (pathExistsNoFollow(manifestPath)) rmSync(manifestPath, { force: true });
        if (!keepParentMarker && pathExistsNoFollow(markerPath)) {
          rmSync(markerPath, { force: true });
        }
        removedPluginDir = rmdirIfEmpty(pluginDir, userHome);
      }
      if (removedPluginDir) {
        actions.push({
          client: 'antigravity',
          action: 'remove',
          path: pluginDir,
          detail: 'removed Antigravity Pharos plugin',
        });
      } else {
        actions.push({
          client: 'antigravity',
          action: 'preserve',
          path: pluginDir,
          detail: keepParentMarker
            ? 'kept Antigravity plugin folder and .pharos-managed marker (legacy skill inventory unavailable)'
            : 'removed Pharos-managed plugin files; kept folder containing user-added files or backups',
        });
      }
    }
  } else {
    actions.push({
      client: 'antigravity',
      action: 'skip',
      path: pluginDir,
      detail: 'plugin not installed',
    });
  }
  const mcpPath = join(configDir, 'mcp_config.json');
  if (existsSync(mcpPath)) {
    actions.push({
      client: 'antigravity',
      action: 'preserve',
      path: mcpPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function isPharosClaudeHookItem(item: unknown, hookScriptPath: string): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const rec = item as { type?: unknown; command?: unknown };
  if (rec.type !== 'command' || typeof rec.command !== 'string') return false;
  const expectedCommand = formatShellNodeCommand(hookScriptPath);
  const legacyCommand = `node ${JSON.stringify(hookScriptPath)}`;
  return rec.command === expectedCommand || rec.command === legacyCommand;
}

/**
 * Strips ONLY exact Pharos-managed hook items targeting the managed script path from a
 * Claude Code SessionStart array while preserving all unrelated user groups and sibling hooks.
 */
function stripPharosClaudeSessionHooks(
  entries: readonly unknown[],
  hookScriptPath: string,
): {
  entries: unknown[];
  removedCount: number;
} {
  let removedCount = 0;
  const out: unknown[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      out.push(entry);
      continue;
    }
    const hooks = (entry as { hooks?: unknown }).hooks;
    if (!Array.isArray(hooks)) {
      out.push(entry);
      continue;
    }
    const keptHooks = hooks.filter((h) => !isPharosClaudeHookItem(h, hookScriptPath));
    const delta = hooks.length - keptHooks.length;
    if (delta > 0) {
      removedCount += delta;
      if (keptHooks.length > 0) {
        out.push({ ...(entry as Record<string, unknown>), hooks: keptHooks });
      }
      continue;
    }
    out.push(entry);
  }
  return { entries: out, removedCount };
}

export function syncClientEventHooks(
  client: HookEventClient,
  userHome: string,
  opts: { includeHook: boolean; dryRun: boolean; uninstall?: boolean },
  actions: SetupActionRecord[],
): void {
  const { hooksDir, configPath, label } = getClientHookTarget(client, userHome);
  const configFileLabel = client === 'claude' ? 'settings.json' : 'hooks.json';
  assertNotSymlink(hooksDir, userHome);
  assertNotSymlink(configPath, userHome);

  const states = CLIENT_HOOK_SPECS.map((spec) => {
    const scriptPath = join(hooksDir, spec.filename);
    assertNotSymlink(scriptPath, userHome);
    const existed = pathExistsNoFollow(scriptPath);
    const existingRaw = existed ? readNonSymlinkTextFile(scriptPath, userHome) : '';
    const managed = !existed || hasManagedHookMarker(existingRaw);
    return { spec, scriptPath, existed, existingRaw, managed };
  });

  if (opts.includeHook && !opts.uninstall) {
    const writtenScripts: Array<{ path: string; prev: FileSnapshot | null }> = [];
    const restoreScriptsOnFailure = () => {
      if (opts.dryRun) return;
      for (const item of writtenScripts) {
        try {
          restoreFileSnapshot(item.path, item.prev, userHome);
        } catch {
          /* ignore secondary rollback error */
        }
      }
    };

    try {
      for (const state of states) {
        if (!state.managed) {
          actions.push({
            client,
            action: 'preserve',
            path: state.scriptPath,
            detail: `kept user-customized ${label} ${state.spec.label} hook (no managed marker; ${configFileLabel} registration left unchanged)`,
          });
          continue;
        }
        const desiredSource = state.spec.source[client];
        if (!state.existed) {
          writeAtomicTextFile(state.scriptPath, desiredSource, opts.dryRun, {
            mode: 0o755,
            boundaryDir: userHome,
          });
          writtenScripts.push({ path: state.scriptPath, prev: null });
          actions.push({
            client,
            action: 'create',
            path: state.scriptPath,
            detail: `lightweight ${state.spec.label} hook to steer ${label} toward Pharos`,
          });
        } else if (state.existingRaw !== desiredSource) {
          const prev = captureFileSnapshot(state.scriptPath, userHome);
          writeAtomicTextFile(state.scriptPath, desiredSource, opts.dryRun, {
            mode: 0o755,
            boundaryDir: userHome,
          });
          writtenScripts.push({ path: state.scriptPath, prev });
          actions.push({
            client,
            action: 'update',
            path: state.scriptPath,
            detail: `updated ${label} ${state.spec.label} hook`,
          });
        } else {
          actions.push({
            client,
            action: 'preserve',
            path: state.scriptPath,
            detail: `${label} ${state.spec.label} hook already up to date`,
          });
        }
      }

      const managedStates = states.filter((s) => s.managed);
      if (managedStates.length === 0) return;

      const configExisted = pathExistsNoFollow(configPath);
      const configDoc = safeParseJsonConfig(configPath, userHome);
      validateClientHooksDoc(configDoc, configPath);
      const hooksObj =
        configDoc.hooks && typeof configDoc.hooks === 'object' && !Array.isArray(configDoc.hooks)
          ? { ...(configDoc.hooks as Record<string, unknown>) }
          : {};

      let allCanonical = true;
      for (const state of managedStates) {
        const existingList = Array.isArray(hooksObj[state.spec.event])
          ? [...(hooksObj[state.spec.event] as unknown[])]
          : [];
        const desiredEntry = buildDesiredClientHookEntry(client, state.spec, state.scriptPath);
        const stripResult = stripPharosClaudeSessionHooks(existingList, state.scriptPath);
        const alreadyMatches =
          stripResult.removedCount === 1 &&
          existingList.length === stripResult.entries.length + 1 &&
          existingList.some((e) => JSON.stringify(e) === JSON.stringify(desiredEntry));
        if (!alreadyMatches) {
          allCanonical = false;
          hooksObj[state.spec.event] = [...stripResult.entries, desiredEntry];
        }
      }

      const nextConfig = {
        ...configDoc,
        hooks: hooksObj,
      };
      const nextSerialized = `${JSON.stringify(nextConfig, null, 2)}\n`;
      const existingRaw = configExisted ? readNonSymlinkTextFile(configPath, userHome) : '';
      if (allCanonical) {
        actions.push({
          client,
          action: 'preserve',
          path: configPath,
          detail: `${label} 4-layer Pharos hook entries already registered`,
        });
      } else if (existingRaw !== nextSerialized) {
        writeAtomicTextFile(configPath, nextSerialized, opts.dryRun, {
          preserveDistinctBackup: configExisted,
          boundaryDir: userHome,
        });
        actions.push({
          client,
          action: configExisted ? 'update' : 'create',
          path: configPath,
          detail: `registered 4-layer Pharos-first hooks in ${configFileLabel} (other hooks/settings preserved)`,
        });
      }
    } catch (err) {
      restoreScriptsOnFailure();
      throw err;
    }
    return;
  }

  // Cleanup (--no-hook or --uninstall): strip managed Pharos hook entries FIRST, then remove managed scripts.
  for (const state of states) {
    if (state.existed && !state.managed) {
      actions.push({
        client,
        action: 'preserve',
        path: state.scriptPath,
        detail: `kept user-customized ${label} ${state.spec.label} hook (no managed marker; ${configFileLabel} left unchanged)`,
      });
    }
  }

  const managedStates = states.filter((s) => s.managed);
  const prevConfigSnapshot = captureFileSnapshot(configPath, userHome);
  let updatedConfig = false;
  if (prevConfigSnapshot !== null && managedStates.length > 0) {
    const configDoc = safeParseJsonConfig(configPath, userHome);
    validateClientHooksDoc(configDoc, configPath);
    const hooksObj =
      configDoc.hooks && typeof configDoc.hooks === 'object' && !Array.isArray(configDoc.hooks)
        ? { ...(configDoc.hooks as Record<string, unknown>) }
        : null;
    if (hooksObj) {
      let totalRemoved = 0;
      for (const state of managedStates) {
        const rawList = hooksObj[state.spec.event];
        if (!Array.isArray(rawList)) continue;
        const stripped = stripPharosClaudeSessionHooks(rawList, state.scriptPath);
        if (stripped.removedCount > 0) {
          totalRemoved += stripped.removedCount;
          if (stripped.entries.length > 0) {
            hooksObj[state.spec.event] = stripped.entries;
          } else {
            delete hooksObj[state.spec.event];
          }
        }
      }
      if (totalRemoved > 0) {
        const nextConfig = { ...configDoc };
        if (Object.keys(hooksObj).length > 0) {
          nextConfig.hooks = hooksObj;
        } else {
          delete nextConfig.hooks;
        }
        writeAtomicTextFile(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, opts.dryRun, {
          preserveDistinctBackup: true,
          boundaryDir: userHome,
        });
        updatedConfig = true;
        actions.push({
          client,
          action: 'remove',
          path: configPath,
          detail: `removed Pharos hook entries from ${configFileLabel} (other hooks/settings preserved)`,
        });
      }
    }
  }

  const removedScripts: Array<{ path: string; snapshot: FileSnapshot }> = [];
  try {
    for (const state of managedStates) {
      if (!state.existed) continue;
      const prevSnap = captureFileSnapshot(state.scriptPath, userHome);
      if (!opts.dryRun) {
        rmSync(state.scriptPath, { force: true });
        if (prevSnap !== null) {
          removedScripts.push({ path: state.scriptPath, snapshot: prevSnap });
        }
      }
      actions.push({
        client,
        action: 'remove',
        path: state.scriptPath,
        detail: opts.uninstall
          ? `removed ${label} Pharos ${state.spec.label} hook`
          : `removed ${label} Pharos ${state.spec.label} hook (--no-hook)`,
      });
    }
    if (!opts.dryRun) {
      rmdirIfEmpty(hooksDir, userHome);
    }
  } catch (err) {
    if (!opts.dryRun) {
      for (const item of removedScripts) {
        try {
          restoreFileSnapshot(item.path, item.snapshot, userHome);
        } catch {
          /* ignore secondary rollback error */
        }
      }
      if (updatedConfig && prevConfigSnapshot !== null) {
        try {
          restoreFileSnapshot(configPath, prevConfigSnapshot, userHome);
        } catch {
          /* ignore secondary rollback error */
        }
      }
    }
    throw err;
  }
}

export function syncClaudeSessionHook(
  userHome: string,
  opts: { includeHook: boolean; dryRun: boolean; uninstall?: boolean },
  actions: SetupActionRecord[],
): void {
  syncClientEventHooks('claude', userHome, opts, actions);
}

function setupClaude(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; includeHook: boolean; dryRun: boolean },
  actions: SetupActionRecord[],
): void {
  syncManagedSkillCopy(
    skillSourceDir,
    join(userHome, '.claude', 'skills', 'pharos-reporter'),
    'claude',
    opts.dryRun,
    actions,
    userHome,
  );

  const claudeMdPath = join(userHome, '.claude', 'CLAUDE.md');
  assertNotSymlink(claudeMdPath, userHome);
  const existed = pathExistsNoFollow(claudeMdPath);
  const existing = existed ? readNonSymlinkTextFile(claudeMdPath, userHome) : '';
  const merged = upsertManagedBlock(existing, RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, claudeMdPath);
  if (merged.changed) {
    writeAtomicTextFile(claudeMdPath, merged.content, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: userHome,
    });
    actions.push({
      client: 'claude',
      action: merged.created ? 'create' : 'update',
      path: claudeMdPath,
      detail: 'managed Pharos reporting rules block',
    });
  } else {
    actions.push({
      client: 'claude',
      action: 'preserve',
      path: claudeMdPath,
      detail: 'managed Pharos rules block already up to date',
    });
  }

  syncClaudeSessionHook(
    userHome,
    { includeHook: opts.includeHook, dryRun: opts.dryRun },
    actions,
  );

  upsertMcpJsonConfig({
    client: 'claude',
    configPath: join(userHome, '.claude.json'),
    boundaryDir: userHome,
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    includeHttpType: true,
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallClaude(
  userHome: string,
  dryRun: boolean,
  actions: SetupActionRecord[],
  skillSourceOverride?: string,
): void {
  removeManagedSkillDir(
    join(userHome, '.claude', 'skills', 'pharos-reporter'),
    'claude',
    dryRun,
    actions,
    'Claude pharos-reporter skill',
    userHome,
    skillSourceOverride,
  );
  syncClaudeSessionHook(userHome, { includeHook: false, dryRun, uninstall: true }, actions);
  const claudeMdPath = join(userHome, '.claude', 'CLAUDE.md');
  assertNotSymlink(claudeMdPath, userHome);
  if (pathExistsNoFollow(claudeMdPath)) {
    const res = removeManagedBlock(
      readNonSymlinkTextFile(claudeMdPath, userHome),
      RULE_BEGIN,
      RULE_END,
      claudeMdPath,
    );
    if (res.removed) {
      writeAtomicTextFile(claudeMdPath, res.content, dryRun, { boundaryDir: userHome });
      actions.push({
        client: 'claude',
        action: 'remove',
        path: claudeMdPath,
        detail: 'removed managed Pharos rules block (user instructions preserved)',
      });
    }
  }
  const claudeJsonPath = join(userHome, '.claude.json');
  if (existsSync(claudeJsonPath)) {
    actions.push({
      client: 'claude',
      action: 'preserve',
      path: claudeJsonPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function setupCodex(
  userHome: string,
  skillSourceDir: string,
  opts: {
    url?: string;
    token?: string;
    includeHook: boolean;
    dryRun: boolean;
    skipSharedSkill: boolean;
  },
  actions: SetupActionRecord[],
): void {
  if (!opts.skipSharedSkill) {
    syncManagedSkillCopy(
      skillSourceDir,
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'codex',
      opts.dryRun,
      actions,
      userHome,
    );
  }

  const agentsMdPath = join(userHome, '.codex', 'AGENTS.md');
  assertNotSymlink(agentsMdPath, userHome);
  const existed = pathExistsNoFollow(agentsMdPath);
  const existing = existed ? readNonSymlinkTextFile(agentsMdPath, userHome) : '';
  const merged = upsertManagedBlock(existing, RULE_BEGIN, RULE_END, PHAROS_AGENT_RULES, agentsMdPath);
  if (merged.changed) {
    writeAtomicTextFile(agentsMdPath, merged.content, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: userHome,
    });
    actions.push({
      client: 'codex',
      action: merged.created ? 'create' : 'update',
      path: agentsMdPath,
      detail: 'managed Pharos reporting rules block',
    });
  } else {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: agentsMdPath,
      detail: 'managed Pharos rules block already up to date',
    });
  }

  syncClientEventHooks(
    'codex',
    userHome,
    { includeHook: opts.includeHook, dryRun: opts.dryRun },
    actions,
  );

  upsertCodexMcpToml({
    configPath: join(userHome, '.codex', 'config.toml'),
    boundaryDir: userHome,
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallCodex(
  userHome: string,
  dryRun: boolean,
  sharedSkillAction: 'remove' | 'retained-for-peer' | 'already-handled',
  actions: SetupActionRecord[],
  skillSourceOverride?: string,
): void {
  syncClientEventHooks('codex', userHome, { includeHook: false, dryRun, uninstall: true }, actions);
  const agentsMdPath = join(userHome, '.codex', 'AGENTS.md');
  assertNotSymlink(agentsMdPath, userHome);
  if (pathExistsNoFollow(agentsMdPath)) {
    const res = removeManagedBlock(
      readNonSymlinkTextFile(agentsMdPath, userHome),
      RULE_BEGIN,
      RULE_END,
      agentsMdPath,
    );
    if (res.removed) {
      writeAtomicTextFile(agentsMdPath, res.content, dryRun, { boundaryDir: userHome });
      actions.push({
        client: 'codex',
        action: 'remove',
        path: agentsMdPath,
        detail: 'removed managed Pharos rules block',
      });
    }
  }
  if (sharedSkillAction === 'remove') {
    removeManagedSkillDir(
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'codex',
      dryRun,
      actions,
      'shared pharos-reporter skill',
      userHome,
      skillSourceOverride,
    );
  } else if (sharedSkillAction === 'retained-for-peer') {
    const sharedSkill = join(userHome, '.agents', 'skills', 'pharos-reporter');
    if (existsSync(sharedSkill)) {
      actions.push({
        client: 'codex',
        action: 'preserve',
        path: sharedSkill,
        detail: 'kept shared pharos-reporter skill (still used by another configured client)',
      });
    }
  }
  const tomlPath = join(userHome, '.codex', 'config.toml');
  if (existsSync(tomlPath)) {
    actions.push({
      client: 'codex',
      action: 'preserve',
      path: tomlPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

const CURSOR_RULE_MDC = [
  '---',
  'description: Report deliverables, progress, visual briefs, and owner decisions to Pharos via MCP',
  'alwaysApply: true',
  '---',
  '',
  PHAROS_AGENT_RULES,
  '',
].join('\n');

function setupCursor(
  userHome: string,
  skillSourceDir: string,
  opts: { url?: string; token?: string; dryRun: boolean; skipSharedSkill: boolean },
  actions: SetupActionRecord[],
): void {
  const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
  assertNotSymlink(rulePath, userHome);
  const existed = pathExistsNoFollow(rulePath);
  const mdc = CURSOR_RULE_MDC;
  const existingRule = existed ? readNonSymlinkTextFile(rulePath, userHome) : '';
  if (existingRule !== mdc) {
    writeAtomicTextFile(rulePath, mdc, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: userHome,
    });
    actions.push({
      client: 'cursor',
      action: existed ? 'update' : 'create',
      path: rulePath,
      detail: 'alwaysApply Cursor rule for Pharos reporting',
    });
  } else {
    actions.push({
      client: 'cursor',
      action: 'preserve',
      path: rulePath,
      detail: 'Cursor Pharos rule already up to date',
    });
  }

  if (!opts.skipSharedSkill) {
    syncManagedSkillCopy(
      skillSourceDir,
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'cursor',
      opts.dryRun,
      actions,
      userHome,
    );
  }

  upsertMcpJsonConfig({
    client: 'cursor',
    configPath: join(userHome, '.cursor', 'mcp.json'),
    boundaryDir: userHome,
    ...(opts.url !== undefined ? { url: opts.url } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
    includeHttpType: false,
    dryRun: opts.dryRun,
    actions,
  });
}

function uninstallCursor(
  userHome: string,
  dryRun: boolean,
  sharedSkillAction: 'remove' | 'retained-for-peer' | 'already-handled',
  actions: SetupActionRecord[],
  skillSourceOverride?: string,
): void {
  const rulePath = join(userHome, '.cursor', 'rules', 'pharos.mdc');
  assertNotSymlink(rulePath, userHome);
  if (pathExistsNoFollow(rulePath)) {
    if (!dryRun) rmSync(rulePath, { force: true });
    actions.push({
      client: 'cursor',
      action: 'remove',
      path: rulePath,
      detail: 'removed Cursor Pharos rule',
    });
  }
  if (sharedSkillAction === 'remove') {
    removeManagedSkillDir(
      join(userHome, '.agents', 'skills', 'pharos-reporter'),
      'cursor',
      dryRun,
      actions,
      'shared pharos-reporter skill',
      userHome,
      skillSourceOverride,
    );
  } else if (sharedSkillAction === 'retained-for-peer') {
    const sharedSkill = join(userHome, '.agents', 'skills', 'pharos-reporter');
    if (existsSync(sharedSkill)) {
      actions.push({
        client: 'cursor',
        action: 'preserve',
        path: sharedSkill,
        detail: 'kept shared pharos-reporter skill (still used by another configured client)',
      });
    }
  }
  const mcpPath = join(userHome, '.cursor', 'mcp.json');
  if (existsSync(mcpPath)) {
    actions.push({
      client: 'cursor',
      action: 'preserve',
      path: mcpPath,
      detail: 'MCP server config preserved on disk (edit manually to remove endpoint/token)',
    });
  }
}

function configureWorkspaceProjectAnchor(
  projectId: string,
  projectDir: string,
  opts: { dryRun: boolean; uninstall: boolean },
  actions: SetupActionRecord[],
): void {
  const resolvedProjectDir = resolve(projectDir);
  const agentsPath = join(resolvedProjectDir, 'AGENTS.md');
  assertNotSymlink(agentsPath, resolvedProjectDir);
  const existed = pathExistsNoFollow(agentsPath);
  const existing = existed ? readNonSymlinkTextFile(agentsPath, resolvedProjectDir) : '';

  if (opts.uninstall) {
    const res = removeManagedBlock(existing, PROJECT_BEGIN, PROJECT_END, agentsPath);
    if (res.removed) {
      writeAtomicTextFile(agentsPath, res.content, opts.dryRun, {
        backupOnce: true,
        boundaryDir: resolvedProjectDir,
      });
      actions.push({
        client: 'workspace',
        action: 'remove',
        path: agentsPath,
        detail: 'removed Pharos project mapping block',
      });
    }
    return;
  }

  const normalizedProjectId = validateWorkspaceProjectId(projectId);
  const blockBody = [
    '## Pharos Project Mapping',
    `- **Pharos Project ID:** \`${normalizedProjectId}\``,
    `- At the start of substantive work in this workspace, proactively call \`project_snapshot\` (\`${normalizedProjectId}\`) and \`list_inbox\` to check active tasks, owner answers, and open requests.`,
    `- Report progress, attached deliverables, visual briefs, and owner decisions for this workspace to Pharos project \`${normalizedProjectId}\` (or create subprojects with \`parentProjectId: "${normalizedProjectId}"\`) using the \`pharos\` MCP tools — always use human-readable titles in replies to the owner, never raw IDs.`,
  ].join('\n');

  const merged = upsertManagedBlock(existing, PROJECT_BEGIN, PROJECT_END, blockBody, agentsPath);
  if (merged.changed) {
    writeAtomicTextFile(agentsPath, merged.content, opts.dryRun, {
      backupOnce: existed,
      boundaryDir: resolvedProjectDir,
    });
    actions.push({
      client: 'workspace',
      action: merged.created ? 'create' : 'update',
      path: agentsPath,
      detail: `anchored workspace to Pharos project ${normalizedProjectId}`,
    });
  } else {
    actions.push({
      client: 'workspace',
      action: 'preserve',
      path: agentsPath,
      detail: `workspace already anchored to ${normalizedProjectId}`,
    });
  }
}

export function runSetupCommand(options: SetupCommandOptions = {}): SetupResult {
  const userHome = resolve(options.userHome ?? homedir());
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const includeHook = options.includeHook ?? true;
  const writeOut = options.writeOut;

  if (options.url !== undefined) {
    validateMcpUrl(options.url);
  }
  const resolvedToken = uninstall ? undefined : resolveAuthToken(options);
  if (resolvedToken && options.url !== undefined) {
    assertSafeCredentialUrl(options.url);
  }

  const detectedClients = detectInstalledAgentClients(userHome);
  const targetClients: SupportedAgentClient[] = options.agents
    ? [...new Set(options.agents)]
    : detectedClients;

  const skillSourceDir = uninstall ? '' : resolveBundledSkillDir(options.skillSourceDir);
  if (!uninstall) {
    // Validate the complete source bundle inventory upfront before mutating any client.
    listRelativeSkillFiles(skillSourceDir);
  }

  const targetSet = new Set(targetClients);
  const cursorRemainsActive =
    !targetSet.has('cursor') && existsSync(join(userHome, '.cursor', 'rules', 'pharos.mdc'));
  const codexRemainsActive =
    !targetSet.has('codex') &&
    existsSync(join(userHome, '.codex', 'AGENTS.md')) &&
    readFileSync(join(userHome, '.codex', 'AGENTS.md'), 'utf8').includes(RULE_BEGIN);
  const removeSharedSkillOnUninstall =
    (targetSet.has('codex') && !cursorRemainsActive) ||
    (targetSet.has('cursor') && !codexRemainsActive);

  // Pre-validate all JSON configs, symlinks, skill file targets, credential transport & markers before mutating any file.
  prevalidateTargets(userHome, targetClients, {
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
    ...(options.projectDir !== undefined ? { projectDir: options.projectDir } : {}),
    ...(options.url !== undefined ? { url: options.url } : {}),
    ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
    ...(!uninstall
      ? { skillSourceDir }
      : options.skillSourceDir !== undefined
        ? { skillSourceDir: options.skillSourceDir }
        : {}),
    includeHook,
    removeSharedSkillOnUninstall,
    uninstall,
  });

  const actions: SetupActionRecord[] = [];

  let sharedSkillHandled = false;
  for (const client of targetClients) {
    if (uninstall) {
      if (client === 'antigravity') {
        uninstallAntigravity(userHome, dryRun, actions, options.skillSourceDir);
      } else if (client === 'claude') {
        uninstallClaude(userHome, dryRun, actions, options.skillSourceDir);
      } else if (client === 'codex') {
        const sharedSkillAction = sharedSkillHandled
          ? 'already-handled'
          : cursorRemainsActive
            ? 'retained-for-peer'
            : 'remove';
        uninstallCodex(userHome, dryRun, sharedSkillAction, actions, options.skillSourceDir);
        if (sharedSkillAction === 'remove') sharedSkillHandled = true;
      } else if (client === 'cursor') {
        const sharedSkillAction = sharedSkillHandled
          ? 'already-handled'
          : codexRemainsActive
            ? 'retained-for-peer'
            : 'remove';
        uninstallCursor(userHome, dryRun, sharedSkillAction, actions, options.skillSourceDir);
        if (sharedSkillAction === 'remove') sharedSkillHandled = true;
      }
      continue;
    }

    if (client === 'antigravity') {
      setupAntigravity(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          includeHook,
          dryRun,
        },
        actions,
      );
    } else if (client === 'claude') {
      setupClaude(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          includeHook,
          dryRun,
        },
        actions,
      );
    } else if (client === 'codex') {
      setupCodex(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          includeHook,
          dryRun,
          skipSharedSkill: sharedSkillHandled,
        },
        actions,
      );
      sharedSkillHandled = true;
    } else if (client === 'cursor') {
      setupCursor(
        userHome,
        skillSourceDir,
        {
          ...(options.url !== undefined ? { url: options.url } : {}),
          ...(resolvedToken !== undefined ? { token: resolvedToken } : {}),
          dryRun,
          skipSharedSkill: sharedSkillHandled,
        },
        actions,
      );
      sharedSkillHandled = true;
    }
  }

  if (options.projectId) {
    configureWorkspaceProjectAnchor(
      options.projectId,
      options.projectDir ?? process.cwd(),
      { dryRun, uninstall },
      actions,
    );
  }

  if (writeOut) {
    const modeLabel = uninstall ? 'Uninstall' : 'Setup';
    writeOut(`Pharos Agent ${modeLabel}${dryRun ? ' (dry run)' : ''}`);
    if (targetClients.length === 0 && !options.projectId) {
      writeOut(
        '  No supported agent clients detected (~/.gemini, ~/.claude, ~/.codex, ~/.cursor). Pass --agent <antigravity|claude|codex|cursor|all> to configure explicitly.',
      );
    } else {
      for (const rec of actions) {
        writeOut(`  [${rec.action}] (${rec.client}) ${rec.path} — ${rec.detail}`);
      }
      if (!dryRun && !uninstall && targetClients.length > 0) {
        writeOut('');
        writeOut('Restart running agent sessions to activate the new Pharos rules and skill.');
        if (includeHook && targetClients.includes('codex')) {
          writeOut('Note: Codex CLI prompts to trust newly registered hooks on first run.');
        }
        writeOut(
          'Next: run `pnpm pharos` (or launch Pharos Desktop) and ask your agent to set up your first project.',
        );
      }
    }
  }

  return {
    detectedClients,
    targetClients,
    actions,
    dryRun,
    uninstall,
  };
}
