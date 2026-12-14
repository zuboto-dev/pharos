import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Compass, Eye, Inbox, Play, Plug, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { onboardingTour } from '../state/onboardingTour';
import { useWorkspace } from '../state/workspace';
import { CopiedIcon, copyToClipboard, useCopiedTick } from './CopyReferenceButton';
import { ExampleVideoModal } from './ExampleVideoModal';
import { Picker } from './Picker';

/** Remembers that this browser saw the first screen, so the Inbox step shows once afterwards. */
export const FIRST_SCREEN_KEY = 'pharos-v2-first-screen';

function readFlag(): string | null {
  try {
    return window.localStorage.getItem(FIRST_SCREEN_KEY);
  } catch {
    return null;
  }
}
function writeFlag(value: 'shown' | 'done') {
  try {
    window.localStorage.setItem(FIRST_SCREEN_KEY, value);
  } catch {
    // Ignore storage errors
  }
}

/** The address agents connect to, read from the running Pharos server. */
export function useMcpAddress(): string | null {
  const { connectionMode } = useWorkspace();
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    if (connectionMode !== 'server') {
      setAddress(null);
      return;
    }
    const controller = new AbortController();
    fetch('/api/health', { signal: controller.signal, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        const endpoint =
          json && typeof json === 'object' && 'mcpEndpoint' in json
            ? (json as { mcpEndpoint?: unknown }).mcpEndpoint
            : undefined;
        if (typeof endpoint === 'string' && endpoint.startsWith('/')) {
          setAddress(`${window.location.origin}${endpoint}`);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [connectionMode]);
  return address;
}

/** Matches `SUPPORTED_AGENT_CLIENTS` in `apps/server/src/setup.ts`, plus auto-detect and Desktop. */
export type SetupClient = 'antigravity' | 'claude' | 'codex' | 'cursor';
export type AgentTab = 'auto' | SetupClient | 'desktop';

export const AGENT_TABS: ReadonlyArray<readonly [AgentTab, string]> = [
  ['auto', 'Auto-detect all agents'],
  ['antigravity', 'Antigravity'],
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['cursor', 'Cursor'],
  ['desktop', 'Claude Desktop (.mcpb) & Desktop App'],
];

const DEFAULT_LOCAL_MCP_URLS = new Set([
  'http://127.0.0.1:4310/mcp',
  'http://localhost:4310/mcp',
]);

/** Exact `pnpm pharos setup` command, passing `--url` only when running on a non-default URL. */
export function setupCommand(url: string, agent?: SetupClient): string {
  const parts = ['pnpm pharos setup'];
  if (agent) parts.push('--agent', agent);
  if (!DEFAULT_LOCAL_MCP_URLS.has(url)) parts.push('--url', url);
  return parts.join(' ');
}

export interface ConnectSnippet {
  where: string;
  text: string;
  label: string;
}

/** The exact command (or config) to paste for each agent, aligned with `pnpm pharos setup`. */
export function connectSnippets(tab: AgentTab, url: string): ConnectSnippet[] {
  if (tab === 'auto') {
    return [
      {
        where: 'Terminal · configures Antigravity, Claude Code, Codex, and Cursor',
        text: setupCommand(url),
        label: 'Copy setup command',
      },
    ];
  }
  if (tab === 'antigravity') {
    return [
      {
        where: 'Terminal · installs Antigravity plugin, rules, skill, and connection',
        text: setupCommand(url, 'antigravity'),
        label: 'Copy Antigravity setup command',
      },
      {
        where: 'Or add manually to ~/.gemini/config/mcp_config.json',
        text: `{ "mcpServers": { "pharos": { "url": "${url}" } } }`,
        label: 'Copy Antigravity config',
      },
    ];
  }
  if (tab === 'claude') {
    return [
      {
        where: 'Terminal · installs Claude Code rules, skill, and connection',
        text: setupCommand(url, 'claude'),
        label: 'Copy Claude Code setup command',
      },
      {
        where: 'Or connect directly in terminal',
        text: `claude mcp add --scope user --transport http pharos ${url}`,
        label: 'Copy Claude Code command',
      },
    ];
  }
  if (tab === 'codex') {
    return [
      {
        where: 'Terminal · installs Codex rules, skill, and connection',
        text: setupCommand(url, 'codex'),
        label: 'Copy Codex setup command',
      },
      {
        where: 'Or connect directly in terminal',
        text: `codex mcp add pharos --url ${url}`,
        label: 'Copy Codex command',
      },
    ];
  }
  if (tab === 'cursor') {
    return [
      {
        where: 'Terminal · installs Cursor rule, skill, and connection',
        text: setupCommand(url, 'cursor'),
        label: 'Copy Cursor setup command',
      },
      {
        where: 'Or add manually to ~/.cursor/mcp.json',
        text: `{ "mcpServers": { "pharos": { "url": "${url}" } } }`,
        label: 'Copy Cursor config',
      },
    ];
  }
  return [
    {
      where:
        'Claude Desktop (.mcpb) · build locally, then open dist/mcpb/pharos-*.mcpb (or download from Releases)',
      text: 'pnpm build && pnpm build:mcpb',
      label: 'Copy Claude Desktop bundle command',
    },
    {
      where: 'Pharos Desktop App & local clients · live connection URL',
      text: url,
      label: 'Copy connection URL',
    },
  ];
}

export function connectNote(tab: AgentTab): string {
  if (tab === 'desktop') {
    return 'Double-click the .mcpb file (or drag into Claude Desktop → Settings → Extensions). It shares the same local workspace as Pharos Desktop and pnpm pharos.';
  }
  if (tab === 'auto') {
    return 'Installs reporting rules, the visual brief skill, and this server’s connection for every detected client. Restart open agent sessions once done.';
  }
  return 'Restart open agent sessions after running setup so the new rules and visual brief skill load.';
}

export const FIRST_PROJECT_PROMPT =
  'Use Pharos to set up a project for <what you are working on>: phases, first tasks, and a visual brief on where it stands.';

export function CopyBlock({ text, where, label }: { text: string; where?: string; label: string }) {
  const { pushToast } = useWorkspace();
  const [copied, flash] = useCopiedTick();
  const copy = async () => {
    const ok = await copyToClipboard(text);
    if (ok) {
      flash();
      pushToast('Copied');
    } else {
      pushToast('Could not copy', 'info');
    }
  };
  return (
    <div className="min-w-0">
      {where && (
        <div className="mb-1 text-small" style={{ color: 'var(--faint)' }}>
          {where}
        </div>
      )}
      <div
        className="flex items-start gap-2 rounded-ctl border py-1.5 pr-1.5 pl-3"
        style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
      >
        <code data-testid="copy-text" className="min-w-0 flex-1 py-1 text-small break-all">
          {text}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          title={copied ? 'Copied' : label}
          aria-label={label}
          data-copied={copied || undefined}
          className="ph-icon-btn ph-press shrink-0"
        >
          <CopiedIcon copied={copied} />
        </button>
      </div>
    </div>
  );
}

/**
 * Pulsing dot while Pharos waits for the agent; the step's number turns to a check once it
 * happened. Wordless; the words are in the tooltip.
 */
function LiveSign({ waiting }: { waiting: string }) {
  return (
    <span
      role="status"
      title={waiting}
      aria-label={waiting}
      className="inline-flex items-center"
    >
      <span className="relative inline-flex h-2.5 w-2.5" aria-hidden="true">
        <span
          className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60"
          style={{ background: 'var(--accent)' }}
        />
        <span
          className="relative inline-flex h-2.5 w-2.5 rounded-full"
          style={{ background: 'var(--accent)' }}
        />
      </span>
    </span>
  );
}

type StepState = 'done' | 'current' | 'next';

function StepMark({ n, state }: { n: number; state: StepState }) {
  const word = state === 'done' ? 'Done' : state === 'current' ? 'Now' : 'Next';
  return (
    <span
      role="img"
      title={word}
      aria-label={word}
      className="tabular grid h-7 w-7 shrink-0 place-items-center rounded-full text-small font-bold transition-colors duration-200"
      style={
        state === 'done'
          ? { background: 'var(--ok-soft)', color: 'var(--ok)' }
          : state === 'current'
            ? { background: 'var(--accent)', color: 'var(--bg)' }
            : { background: 'var(--surface-2)', color: 'var(--mute)' }
      }
    >
      {state === 'done' ? (
        <Check className="ph-step-check h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        n
      )}
    </span>
  );
}

function Step({
  n,
  state,
  title,
  side,
  open,
  delayClass,
  children,
}: {
  n: number;
  state: StepState;
  title: string;
  side?: ReactNode;
  open?: boolean;
  delayClass?: string;
  children?: ReactNode;
}) {
  const isOpen = (open ?? state === 'current') && Boolean(children);
  return (
    <li
      data-step={n}
      data-step-state={state}
      aria-current={state === 'current' ? 'step' : undefined}
      className={`ph-panel ph-step-card ph-onboard-enter flex gap-3.5 px-5 py-4 ${delayClass ?? ''}`}
      style={
        state === 'current'
          ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 3px var(--accent-soft)' }
          : undefined
      }
    >
      <StepMark n={n} state={state} />
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 items-center justify-between gap-3">
          <h2
            className="text-lead font-semibold transition-colors duration-200"
            style={{ color: state === 'next' ? 'var(--ink)' : 'var(--ink)' }}
          >
            {title}
          </h2>
          {side}
        </div>
        {children && (
          <div
            className="ph-collapse"
            data-open={isOpen ? 'true' : 'false'}
            aria-hidden={!isOpen}
            inert={!isOpen || undefined}
          >
            <div>
              <div className="space-y-3 pt-3">{children}</div>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

export function ConnectAgent({ address }: { address: string | null }) {
  const { connectionMode } = useWorkspace();
  const [tab, setTab] = useState<AgentTab>('auto');

  if (!address) {
    if (connectionMode === 'server') {
      return (
        <div className="text-body" style={{ color: 'var(--mute)' }}>
          Connecting to the local Pharos server…
        </div>
      );
    }
    return (
      <div className="space-y-2.5" data-agent-offline="">
        <div className="text-body" style={{ color: 'var(--mute)' }}>
          Run these two commands from your Pharos folder to connect your agents and launch locally:
        </div>
        <CopyBlock
          where="1. Configure Antigravity, Claude Code, Codex, and Cursor"
          text="pnpm pharos setup"
          label="Copy setup command"
        />
        <CopyBlock
          where="2. Start the local workspace"
          text="pnpm pharos"
          label="Copy start command"
        />
      </div>
    );
  }

  return (
    <>
      {/* The agent list can grow, so it is one dropdown with the current agent shown */}
      <Picker
        label="Agent"
        value={tab}
        options={AGENT_TABS.map(([id, label]) => ({ value: id, label }))}
        onChange={(v) => setTab(v as AgentTab)}
        className="w-full max-w-sm"
      />
      <div className="space-y-2.5" data-agent-snippets={tab}>
        {connectSnippets(tab, address).map((s) => (
          <CopyBlock key={s.where} where={s.where} text={s.text} label={s.label} />
        ))}
      </div>
      <div className="text-small" style={{ color: 'var(--mute)' }}>
        {connectNote(tab)}
      </div>
    </>
  );
}

const AGENT_DISPLAY_NAME: Record<string, string> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
};

function formatAgentName(id: string): string {
  return AGENT_DISPLAY_NAME[id.toLowerCase()] ?? id;
}

/**
 * First screen for a workspace with no project of the person's own.
 * Adapts seamlessly to how Pharos was installed:
 *   1. Already connected at install -> quiet status strip + single focused prompt card (zero Step-1 wall)
 *   2. Setup already configured locally -> quiet "restart session" strip + focused prompt card
 *   3. Local / Desktop fresh install -> 1-click "Connect detected agents" button + always-visible prompt
 *   4. Remote / Docker server -> compact setup command + always-visible prompt
 */
export function FirstRunPanel({ revisit = false }: { revisit?: boolean }) {
  const {
    ownProjectCount,
    demoSandbox,
    agentConnectedAt,
    agentClient,
    localAgents,
    refreshLocalAgents,
    connectLocalAgents,
    exampleProjectId,
    sampleProjectCount,
    samplesHidden,
    setSamplesHidden,
  } = useWorkspace();
  const address = useMcpAddress();
  const navigate = useNavigate();
  const connected = Boolean(agentConnectedAt);
  const configuredSet = new Set(localAgents.configured);
  const unconfiguredLocal = localAgents.detected.filter((c) => !configuredSet.has(c));
  const hasConfiguredLocal = !connected && localAgents.configured.length > 0;
  const hasDetectedLocal =
    !connected && !hasConfiguredLocal && localAgents.available && unconfiguredLocal.length > 0;

  const [reopenConnect, setReopenConnect] = useState(false);
  const [connectingLocal, setConnectingLocal] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);

  useEffect(() => {
    if (!revisit && !demoSandbox && readFlag() !== 'done') writeFlag('shown');
  }, [demoSandbox, revisit]);

  useEffect(() => {
    refreshLocalAgents();
  }, [refreshLocalAgents]);

  const handleConnectLocal = async () => {
    if (connectingLocal || unconfiguredLocal.length === 0) return;
    setConnectingLocal(true);
    try {
      await connectLocalAgents(unconfiguredLocal);
    } finally {
      setConnectingLocal(false);
    }
  };

  const startGuidedTour = () => {
    if (exampleProjectId) {
      setSamplesHidden(false);
      onboardingTour.start(exampleProjectId);
    } else {
      onboardingTour.start();
    }
  };

  const lookAtExample = () => {
    if (!exampleProjectId) return;
    setSamplesHidden(false);
    void navigate(`/projects/${exampleProjectId}`);
  };

  const sampleNoun = sampleProjectCount === 1 ? 'project' : 'projects';
  const sampleVerb = sampleProjectCount === 1 ? 'is' : 'are';
  const promptFocused = connected || hasConfiguredLocal;

  const subtitle = connected
    ? 'Your agent is ready — paste the prompt below and your first live project and visual brief will appear here automatically.'
    : hasConfiguredLocal
      ? 'Setup is ready — restart your agent session once, then paste the prompt below to start your first project.'
      : hasDetectedLocal
        ? 'Connect your local agents in one click, then paste the prompt below to start your first live project.'
        : 'Connect an agent and paste the prompt below — your first project and visual brief appear here live.';

  return (
    <section className="mx-auto max-w-3xl" aria-label="Start with Pharos">
      <div className="ph-onboard-enter">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="ph-title">Start with Pharos</h1>
          {revisit && ownProjectCount > 0 && (
            <Link
              to="/"
              className="ph-press inline-flex h-ctl items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold no-underline hover:bg-[var(--surface-2)]"
              style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
            >
              Back to Portfolio
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>
        <p className="mt-1.5 text-body" style={{ color: 'var(--mute)' }}>
          {subtitle}
        </p>
      </div>

      <ol className="mt-5 space-y-3">
        {/* Single persistent Step 1 element so connecting animates smoothly via CSS grid-template-rows instead of unmounting */}
        <li
          data-step="1"
          data-step-state={connected ? 'done' : 'current'}
          aria-current={!connected && !hasConfiguredLocal ? 'step' : undefined}
          data-local-autoconnect={hasDetectedLocal ? '' : undefined}
          className={`ph-panel ph-step-card ph-onboard-enter ph-onboard-delay-1 flex gap-3.5 px-5 ${
            connected || hasConfiguredLocal ? 'py-3' : 'py-4'
          }`}
          style={
            !connected && !hasConfiguredLocal
              ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 3px var(--accent-soft)' }
              : undefined
          }
        >
          <StepMark n={1} state={connected || hasConfiguredLocal ? 'done' : 'current'} />
          <div className="min-w-0 flex-1">
            <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
              {connected ? (
                <span
                  role="status"
                  aria-label="An agent is connected"
                  title={`Connected ${new Date(agentConnectedAt!).toLocaleString()}`}
                  className="truncate text-body font-semibold"
                  style={{ color: 'var(--ink)' }}
                >
                  Connected ·{' '}
                  <span style={{ color: 'var(--ok)' }}>{agentClient ?? 'Agent'}</span>
                </span>
              ) : hasConfiguredLocal ? (
                <div className="min-w-0">
                  <div className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
                    Configured for {localAgents.configured.map(formatAgentName).join(', ')}
                  </div>
                  <div className="text-small" style={{ color: 'var(--mute)' }}>
                    Restart your open agent session once so it connects automatically.
                  </div>
                </div>
              ) : hasDetectedLocal ? (
                <h2 className="text-lead font-semibold" style={{ color: 'var(--ink)' }}>
                  Connect your local agents in 1 click
                </h2>
              ) : (
                <h2 className="text-lead font-semibold" style={{ color: 'var(--ink)' }}>
                  Connect an agent
                </h2>
              )}

              <div className="flex shrink-0 items-center gap-2">
                {!connected && <LiveSign waiting="Waiting for an agent to connect" />}
                {(connected || hasConfiguredLocal) && (
                  <button
                    type="button"
                    aria-expanded={reopenConnect}
                    onClick={() => setReopenConnect((v) => !v)}
                    className="ph-press inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2 text-small font-semibold hover:bg-[var(--surface-2)]"
                    style={{ color: 'var(--mute)' }}
                  >
                    {reopenConnect ? 'Hide setup' : connected ? 'Add another' : 'Manual setup'}
                  </button>
                )}
              </div>
            </div>

            {hasDetectedLocal && (
              <div className="mt-1.5">
                <p className="text-small" style={{ color: 'var(--mute)' }}>
                  Detected on this machine:{' '}
                  <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                    {localAgents.detected.map(formatAgentName).join(', ')}
                  </span>
                  . Installs Pharos MCP, reporting rules, and the visual brief skill — no terminal
                  needed.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-connect-local-btn=""
                    disabled={connectingLocal}
                    onClick={() => void handleConnectLocal()}
                    className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-3.5 text-body font-semibold hover:opacity-90 disabled:opacity-60"
                    style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                  >
                    <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                    {connectingLocal ? 'Connecting…' : 'Connect detected agents'}
                  </button>
                  <button
                    type="button"
                    aria-expanded={reopenConnect}
                    onClick={() => setReopenConnect((v) => !v)}
                    className="ph-press inline-flex h-ctl cursor-pointer items-center rounded-ctl border px-2.5 text-small font-semibold hover:bg-[var(--surface-2)]"
                    style={{ borderColor: 'var(--line-strong)', color: 'var(--mute)' }}
                  >
                    {reopenConnect ? 'Hide manual setup' : 'Manual setup'}
                  </button>
                </div>
              </div>
            )}

            <div
              className="ph-collapse"
              data-open={
                (!connected && !hasConfiguredLocal && !hasDetectedLocal) || reopenConnect
                  ? 'true'
                  : 'false'
              }
              aria-hidden={
                !((!connected && !hasConfiguredLocal && !hasDetectedLocal) || reopenConnect)
              }
              inert={
                !((!connected && !hasConfiguredLocal && !hasDetectedLocal) || reopenConnect) ||
                undefined
              }
            >
              <div>
                <div className="space-y-3 pt-3">
                  <ConnectAgent address={address} />
                </div>
              </div>
            </div>
          </div>
        </li>

        {/* Primary prompt card: ALWAYS visible immediately — zero clicks to see what to paste */}
        <Step
          n={2}
          state={promptFocused ? 'current' : 'next'}
          open
          delayClass="ph-onboard-delay-2"
          title="Ask it to set up your first project"
          side={
            connected ? (
              <LiveSign waiting="Waiting for your first project" />
            ) : (
              <span className="text-small" style={{ color: 'var(--faint)' }}>
                {hasConfiguredLocal ? 'Ready once restarted' : 'Ready after connecting'}
              </span>
            )
          }
        >
          <CopyBlock
            text={FIRST_PROJECT_PROMPT}
            where="Paste into Antigravity, Claude Code, Codex, or Cursor"
            label="Copy prompt"
          />
          <div className="text-small" style={{ color: 'var(--mute)' }}>
            Phases, tasks, a visual brief, and any open decisions appear here live — no reload
            needed.
          </div>
        </Step>
      </ol>

      {/* Single calm preview strip: watch 21s example usage OR take interactive tour */}
      <div
        className="ph-onboard-enter ph-onboard-delay-3 mt-6 border-t pt-5"
        style={{ borderColor: 'var(--line)' }}
      >
        <div className="text-small font-semibold" style={{ color: 'var(--faint)' }}>
          Want to see how it feels first?
        </div>

        <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            data-watch-example-video=""
            onClick={() => setVideoOpen(true)}
            className="ph-panel ph-press group flex cursor-pointer items-center gap-3.5 p-3 text-left hover:border-[var(--ink)]"
          >
            <div
              className="relative w-28 shrink-0 overflow-hidden rounded-ctl border"
              style={{ borderColor: 'var(--line)', background: 'var(--ink)' }}
            >
              <img
                src="/onboarding-walkthrough-poster.webp"
                alt="Preview of Pharos 21-second example usage walkthrough"
                className="block aspect-video w-full object-cover opacity-90 transition-opacity duration-200 group-hover:opacity-100"
              />
              <span
                className="absolute inset-0 grid place-items-center"
                aria-hidden="true"
              >
                <span
                  className="grid h-7 w-7 place-items-center rounded-full"
                  style={{ background: 'var(--accent)', color: 'var(--bg)' }}
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                </span>
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
                Watch 21s example usage
              </div>
              <div className="mt-0.5 text-small" style={{ color: 'var(--mute)' }}>
                Prompt → Plan → Visual brief → 1-click decision
              </div>
            </div>
          </button>

          {exampleProjectId && (
            <div className="ph-panel flex items-center justify-between gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
                  Try a 30s guided tour
                </div>
                <div className="mt-0.5 text-small" style={{ color: 'var(--mute)' }}>
                  Step through live Portfolio, Plan, Library, Inbox, and ⌘K.
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-tour-start=""
                    onClick={startGuidedTour}
                    className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl px-2.5 text-small font-semibold hover:opacity-90"
                    style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                  >
                    <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                    Take interactive tour
                  </button>
                  <button
                    type="button"
                    onClick={lookAtExample}
                    className="ph-press inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-normal hover:bg-[var(--surface-2)]"
                    style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
                  >
                    <Eye className="h-3 w-3" aria-hidden="true" />
                    Look at an example
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {sampleProjectCount > 0 && (
          <div
            data-starter-toggle=""
            className="ph-onboard-enter ph-onboard-delay-4 mt-4 flex flex-wrap items-center justify-between gap-3 pt-1"
          >
            <div className="min-w-0 text-small" style={{ color: 'var(--mute)' }}>
              <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                {samplesHidden ? 'Blank workspace' : 'Starter examples shown'}
              </span>
              {' · '}
              {samplesHidden
                ? `${sampleProjectCount} fictional starter ${sampleNoun} ${sampleVerb} tucked away until you want a tour.`
                : `${sampleProjectCount} fictional starter ${sampleNoun} ${sampleVerb} visible in the sidebar.`}
            </div>
            <div
              role="group"
              aria-label="Workspace starter mode"
              className="inline-flex shrink-0 rounded-ctl border p-0.5"
              style={{ borderColor: 'var(--line-control)', background: 'var(--bg)' }}
            >
              <button
                type="button"
                aria-pressed={samplesHidden}
                onClick={() => setSamplesHidden(true)}
                className="ph-press inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2.5 text-small font-semibold"
                style={
                  samplesHidden
                    ? { background: 'var(--ink)', color: 'var(--bg)' }
                    : { background: 'transparent', color: 'var(--mute)' }
                }
              >
                Blank workspace
              </button>
              <button
                type="button"
                aria-pressed={!samplesHidden}
                onClick={() => setSamplesHidden(false)}
                className="ph-press inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2.5 text-small font-semibold"
                style={
                  !samplesHidden
                    ? { background: 'var(--ink)', color: 'var(--bg)' }
                    : { background: 'transparent', color: 'var(--mute)' }
                }
              >
                Starter examples
              </button>
            </div>
          </div>
        )}
      </div>

      <ExampleVideoModal
        open={videoOpen}
        onClose={() => setVideoOpen(false)}
        onStartTour={exampleProjectId ? startGuidedTour : undefined}
      />
    </section>
  );
}

/**
 * Shown once on the Portfolio when the first project lands — OR on the very first browser visit
 * if the user's agent already installed Pharos and published a project before they opened the UI.
 */
export function FirstRunDone() {
  const { data, ownProjectCount, connectionMode, demoSandbox } = useWorkspace();
  const [show, setShow] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);

  useEffect(() => {
    if (ownProjectCount === 0) return;
    if (demoSandbox) {
      setShow(true);
      return;
    }
    const flag = readFlag();
    if (flag === 'shown' || (flag === null && connectionMode === 'server')) {
      setShow(true);
      writeFlag('done');
    }
  }, [connectionMode, demoSandbox, ownProjectCount]);

  if (!show) return null;
  const ownIds = new Set(data.projects.filter((p) => !p.isSample).map((p) => p.id));
  const firstBrief = data.documents.find((d) => ownIds.has(d.projectId) && !d.archivedAt);
  const firstProjectId = firstBrief?.projectId ?? data.projects.find((p) => !p.isSample)?.id ?? null;

  return (
    <>
      <section
        aria-label="Your first project is in"
        className="ph-panel ph-onboard-enter mt-5 flex flex-wrap items-center gap-3 px-5 py-3.5"
      >
        <StepMark n={1} state="done" />
        <span className="min-w-0 flex-1 text-lead font-semibold">
          {firstBrief
            ? 'Your first visual brief is live — what waits on you shows up in the Inbox'
            : 'What waits on you shows up in the Inbox'}
        </span>
        {firstBrief && (
          <Link
            to={`/projects/${firstBrief.projectId}/docs/${firstBrief.id}`}
            className="ph-press inline-flex h-ctl items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold no-underline hover:bg-[var(--surface-2)]"
            style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
          >
            Open brief
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        )}
        <button
          type="button"
          data-watch-example-video=""
          onClick={() => setVideoOpen(true)}
          className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold hover:bg-[var(--surface-2)]"
          style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          21s video
        </button>
        <button
          type="button"
          data-tour-start=""
          onClick={() => onboardingTour.start(firstProjectId)}
          className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold hover:bg-[var(--surface-2)]"
          style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
        >
          <Compass className="h-3.5 w-3.5" aria-hidden="true" />
          Take 30s tour
        </button>
        <Link
          to="/inbox"
          className="ph-press inline-flex h-ctl items-center gap-1.5 rounded-ctl px-3 text-body font-semibold no-underline hover:opacity-90"
          style={{ background: 'var(--ink)', color: 'var(--bg)' }}
        >
          <Inbox className="h-3.5 w-3.5" aria-hidden="true" />
          Inbox
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
        <button
          type="button"
          onClick={() => setShow(false)}
          title="Close"
          aria-label="Close"
          className="ph-icon-btn ph-press shrink-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </section>
      <ExampleVideoModal
        open={videoOpen}
        onClose={() => setVideoOpen(false)}
        onStartTour={() => onboardingTour.start(firstProjectId)}
      />
    </>
  );
}
