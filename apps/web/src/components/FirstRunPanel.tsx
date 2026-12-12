import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Eye, Inbox, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useWorkspace } from '../state/workspace';
import { CopiedIcon, copyToClipboard, useCopiedTick } from './CopyReferenceButton';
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
          className="ph-icon-btn shrink-0"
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
      className="tabular grid h-7 w-7 shrink-0 place-items-center rounded-full text-small font-bold"
      style={
        state === 'done'
          ? { background: 'var(--ok-soft)', color: 'var(--ok)' }
          : state === 'current'
            ? { background: 'var(--accent)', color: 'var(--bg)' }
            : { background: 'var(--surface-2)', color: 'var(--mute)' }
      }
    >
      {state === 'done' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : n}
    </span>
  );
}

function Step({
  n,
  state,
  title,
  side,
  open,
  children,
}: {
  n: number;
  state: StepState;
  title: string;
  side?: ReactNode;
  open?: boolean;
  children?: ReactNode;
}) {
  const showBody = (open ?? state === 'current') && Boolean(children);
  return (
    <li
      data-step={n}
      data-step-state={state}
      aria-current={state === 'current' ? 'step' : undefined}
      className="ph-panel flex gap-3.5 px-5 py-4"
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
            className="text-lead font-semibold"
            style={{ color: state === 'next' ? 'var(--mute)' : 'var(--ink)' }}
          >
            {title}
          </h2>
          {side}
        </div>
        {showBody && <div className="mt-3 space-y-3">{children}</div>}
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

/**
 * First screen for a workspace with no project of the person's own: connect an agent, have
 * it set up the first project and visual brief, see it arrive live. Gives way to the
 * Portfolio as soon as the first project arrives.
 */
export function FirstRunPanel() {
  const {
    agentConnectedAt,
    agentClient,
    exampleProjectId,
    sampleProjectCount,
    samplesHidden,
    setSamplesHidden,
  } = useWorkspace();
  const address = useMcpAddress();
  const navigate = useNavigate();
  const connected = Boolean(agentConnectedAt);
  const [peekPrompt, setPeekPrompt] = useState(false);
  const [reopenConnect, setReopenConnect] = useState(false);

  useEffect(() => {
    if (readFlag() !== 'done') writeFlag('shown');
  }, []);

  const lookAtExample = () => {
    if (!exampleProjectId) return;
    setSamplesHidden(false);
    void navigate(`/projects/${exampleProjectId}`);
  };

  const sampleNoun = sampleProjectCount === 1 ? 'project' : 'projects';
  const sampleVerb = sampleProjectCount === 1 ? 'is' : 'are';

  return (
    <section className="mx-auto max-w-3xl" aria-label="Start with Pharos">
      <h1 className="ph-title">Start with Pharos</h1>
      <div className="mt-1.5 text-body" style={{ color: 'var(--mute)' }}>
        Connect an agent, paste one prompt, and watch your first project and visual brief appear
        live.
      </div>

      <ol className="mt-5 space-y-3">
        <Step
          n={1}
          state={connected ? 'done' : 'current'}
          open={!connected || reopenConnect}
          title="Connect an agent"
          side={
            connected ? (
              <div className="flex items-center gap-2">
                <span
                  role="status"
                  aria-label="An agent is connected"
                  title={`Connected ${new Date(agentConnectedAt!).toLocaleString()}`}
                  className="truncate text-small font-semibold"
                  style={{ color: 'var(--ok)' }}
                >
                  {agentClient ?? ''}
                </span>
                <button
                  type="button"
                  aria-expanded={reopenConnect}
                  onClick={() => setReopenConnect((v) => !v)}
                  className="inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2 text-small font-semibold transition hover:bg-[var(--surface-2)]"
                  style={{ color: 'var(--mute)' }}
                >
                  {reopenConnect ? 'Hide setup' : 'Add another'}
                </button>
              </div>
            ) : (
              <LiveSign waiting="Waiting for an agent to connect" />
            )
          }
        >
          <ConnectAgent address={address} />
        </Step>
        <Step
          n={2}
          state={connected ? 'current' : 'next'}
          open={connected || peekPrompt}
          title="Ask it to set up your first project"
          side={
            connected ? (
              <LiveSign waiting="Waiting for your first project" />
            ) : (
              <button
                type="button"
                aria-expanded={peekPrompt}
                onClick={() => setPeekPrompt((v) => !v)}
                className="inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2 text-small font-semibold transition hover:bg-[var(--surface-2)]"
                style={{ color: 'var(--mute)' }}
              >
                {peekPrompt ? 'Hide prompt' : 'Show prompt'}
              </button>
            )
          }
        >
          <CopyBlock
            text={FIRST_PROJECT_PROMPT}
            where="Paste into your agent"
            label="Copy prompt"
          />
          <div className="text-small" style={{ color: 'var(--mute)' }}>
            Your project, phases, tasks, and first visual brief appear here live — no reload needed.
          </div>
        </Step>
      </ol>

      {sampleProjectCount > 0 && (
        <div
          data-starter-toggle=""
          className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t pt-4"
          style={{ borderColor: 'var(--line)' }}
        >
          <div className="min-w-0">
            <div className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
              {samplesHidden ? 'Blank workspace' : 'Starter examples shown'}
            </div>
            <div className="text-small" style={{ color: 'var(--mute)' }}>
              {samplesHidden
                ? `${sampleProjectCount} fictional starter ${sampleNoun} ${sampleVerb} tucked away until you want a tour.`
                : `${sampleProjectCount} fictional starter ${sampleNoun} ${sampleVerb} visible in the sidebar. Switch back to blank anytime.`}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Workspace starter mode"
              className="inline-flex rounded-ctl border p-0.5"
              style={{ borderColor: 'var(--line-control)', background: 'var(--bg)' }}
            >
              <button
                type="button"
                aria-pressed={samplesHidden}
                onClick={() => setSamplesHidden(true)}
                className="inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2.5 text-small font-semibold transition"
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
                className="inline-flex h-ctl-sm cursor-pointer items-center rounded-ctl px-2.5 text-small font-semibold transition"
                style={
                  !samplesHidden
                    ? { background: 'var(--ink)', color: 'var(--bg)' }
                    : { background: 'transparent', color: 'var(--mute)' }
                }
              >
                Starter examples
              </button>
            </div>
            {exampleProjectId && (
              <button
                type="button"
                onClick={lookAtExample}
                className="inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-body font-normal transition hover:bg-[var(--surface-2)]"
                style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                Look at an example
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Shown once on the Portfolio right after the first project arrives: the two steps done and
 * where to look next.
 */
export function FirstRunDone() {
  const { data } = useWorkspace();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (readFlag() === 'shown') {
      setShow(true);
      writeFlag('done');
    }
  }, []);
  if (!show) return null;
  const ownIds = new Set(data.projects.filter((p) => !p.isSample).map((p) => p.id));
  const firstBrief = data.documents.find((d) => ownIds.has(d.projectId) && !d.archivedAt);
  return (
    <section
      aria-label="Your first project is in"
      className="ph-panel mt-5 flex flex-wrap items-center gap-3.5 px-5 py-3.5"
    >
      <StepMark n={1} state="done" />
      <StepMark n={2} state="done" />
      <StepMark n={3} state="current" />
      <span className="min-w-0 flex-1 text-lead font-semibold">
        {firstBrief
          ? 'Your first visual brief is live — what waits on you shows up in the Inbox'
          : 'What waits on you shows up in the Inbox'}
      </span>
      {firstBrief && (
        <Link
          to={`/projects/${firstBrief.projectId}/docs/${firstBrief.id}`}
          className="inline-flex h-ctl items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold no-underline transition hover:bg-[var(--surface-2)]"
          style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
        >
          Open brief
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      )}
      <Link
        to="/inbox"
        className="inline-flex h-ctl items-center gap-1.5 rounded-ctl px-3 text-body font-semibold no-underline transition hover:opacity-90"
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
        className="ph-icon-btn shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </section>
  );
}
