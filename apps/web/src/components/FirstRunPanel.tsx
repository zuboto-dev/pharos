import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Copy, Eye, Inbox, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useWorkspace } from '../state/workspace';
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
    if (connectionMode !== 'server') return;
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

type AgentTab = 'claude' | 'codex' | 'gemini';
const AGENT_TABS: Array<[AgentTab, string]> = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['gemini', 'Gemini / Antigravity'],
];

/** The exact line (or config) to paste for each agent, built from the server's address. */
export function connectSnippets(tab: AgentTab, url: string): Array<{ where: string; text: string }> {
  if (tab === 'claude') {
    return [{ where: 'Terminal', text: `claude mcp add --transport http pharos ${url}` }];
  }
  if (tab === 'codex') {
    return [{ where: 'Terminal', text: `codex mcp add pharos --url ${url}` }];
  }
  return [
    { where: 'Gemini CLI, terminal', text: `gemini mcp add --transport http pharos ${url}` },
    {
      where: 'Antigravity, mcp_config.json',
      text: `{ "mcpServers": { "pharos": { "serverUrl": "${url}" } } }`,
    },
  ];
}

export const FIRST_PROJECT_PROMPT =
  'Use Pharos to set up a project for <what you are working on>: phases, first tasks, and a short report on where it stands.';

export function CopyBlock({ text, where, label }: { text: string; where?: string; label: string }) {
  const { pushToast } = useWorkspace();
  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast('Copied'))
      .catch(() => pushToast('Could not copy', 'info'));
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
          onClick={copy}
          title={label}
          aria-label={label}
          className="ph-icon-btn shrink-0"
        >
          <Copy className="h-3.5 w-3.5" />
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
  children,
}: {
  n: number;
  state: StepState;
  title: string;
  side?: ReactNode;
  children?: ReactNode;
}) {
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
        {state === 'current' && children && <div className="mt-3 space-y-3">{children}</div>}
      </div>
    </li>
  );
}

export function ConnectAgent({ address }: { address: string | null }) {
  const [tab, setTab] = useState<AgentTab>('claude');
  if (!address) {
    return (
      <div className="text-body" style={{ color: 'var(--mute)' }}>
        Start the Pharos server to see the address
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
        className="w-[240px]"
      />
      <div className="space-y-2.5" data-agent-snippets={tab}>
        {connectSnippets(tab, address).map((s) => (
          <CopyBlock key={s.where} where={s.where} text={s.text} label="Copy" />
        ))}
      </div>
    </>
  );
}

/**
 * First screen for a workspace with no project of the person's own: connect an agent, have
 * it set up the first project, see it work. One step at a time; it gives way to the
 * Portfolio as soon as the first project arrives.
 */
export function FirstRunPanel() {
  const { agentConnectedAt, agentClient, exampleProjectId, setSamplesHidden } = useWorkspace();
  const address = useMcpAddress();
  const navigate = useNavigate();
  const connected = Boolean(agentConnectedAt);

  useEffect(() => {
    if (readFlag() !== 'done') writeFlag('shown');
  }, []);

  const lookAtExample = () => {
    if (!exampleProjectId) return;
    setSamplesHidden(false);
    void navigate(`/projects/${exampleProjectId}`);
  };

  return (
    <section className="mx-auto max-w-[720px]" aria-label="Start with Pharos">
      <h1 className="text-title font-bold leading-tight tracking-tight">Start with Pharos</h1>

      <ol className="mt-5 space-y-3">
        <Step
          n={1}
          state={connected ? 'done' : 'current'}
          title="Connect an agent"
          side={
            connected ? (
              <span
                role="status"
                aria-label="An agent is connected"
                title={`Connected ${new Date(agentConnectedAt!).toLocaleString()}`}
                className="truncate text-small font-semibold"
                style={{ color: 'var(--ok)' }}
              >
                {agentClient ?? ''}
              </span>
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
          title="Ask it to set up your first project"
          side={
            connected ? (
              <LiveSign waiting="Waiting for your first project" />
            ) : undefined
          }
        >
          <CopyBlock text={FIRST_PROJECT_PROMPT} where="Paste into your agent" label="Copy" />
        </Step>
      </ol>

      {exampleProjectId && (
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={lookAtExample}
            className="inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-2.5 text-body font-normal transition hover:bg-[var(--surface-2)]"
            style={{ color: 'var(--mute)' }}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Look at an example
          </button>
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
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (readFlag() === 'shown') {
      setShow(true);
      writeFlag('done');
    }
  }, []);
  if (!show) return null;
  return (
    <section
      aria-label="Your first project is in"
      className="ph-panel mt-5 flex items-center gap-3.5 px-5 py-3.5"
    >
      <StepMark n={1} state="done" />
      <StepMark n={2} state="done" />
      <StepMark n={3} state="current" />
      <span className="min-w-0 flex-1 text-lead font-semibold">
        What waits on you shows up in the Inbox
      </span>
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
