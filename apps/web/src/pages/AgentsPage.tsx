import { useMemo } from 'react';
import { ArrowRight, Clock, Plug, Wrench } from 'lucide-react';
import { Link } from 'react-router';
import { getClaimAgeInfo, type ItemStatus, type WorkspaceData } from '@pharos/schema';
import { taskHref } from '../components/ConnectedStrip';
import { EmptyLine } from '../components/EmptyLine';
import { ForceReleaseControl, useNowTick } from '../components/ForceReleaseControl';
import {
  CONNECTION_WORD,
  ConnectionDot,
  TaskStatusMark,
  useConnectionState,
} from '../components/Marks';
import { LoadSign, MorePage, MoreRow, MoreSection } from '../components/MorePage';
import { PersonMark } from '../components/PersonMark';
import { personKind } from '../lib/people';
import { formatClaimTime, formatRelativeTime } from '../lib/theme';
import { useAgentConnection, useServerHealth } from '../lib/serverInfo';
import { useWorkspace } from '../state/workspace';

export interface AgentSeen {
  name: string;
  /** Tasks this agent has claimed that are in progress. */
  working: number;
  /** Open or blocked tasks assigned to it. */
  waiting: number;
  /** The latest time it did something recorded in the workspace. */
  lastSeen: string | null;
}

/**
 * The agents named in the workspace (assigned, claiming, creating or commenting on tasks), with
 * what they hold now and when they last did something. The owner and people are left out.
 */
export function agentsInWorkspace(data: WorkspaceData): AgentSeen[] {
  const byKey = new Map<string, AgentSeen>();
  const touch = (name: string | undefined, at: string | undefined, add?: 'working' | 'waiting') => {
    if (!name) return;
    const kind = personKind(name);
    if (kind === 'owner' || kind === 'person' || name.trim().toLowerCase() === 'all') return;
    const key = name.trim().toLowerCase();
    const seen = byKey.get(key) ?? { name: name.trim(), working: 0, waiting: 0, lastSeen: null };
    if (add) seen[add] += 1;
    if (at && (!seen.lastSeen || at > seen.lastSeen)) seen.lastSeen = at;
    byKey.set(key, seen);
  };
  const isOpen = (s: ItemStatus) => s === 'open' || s === 'blocked';
  for (const item of data.items) {
    touch(item.claimedBy, item.claimedAt, item.status === 'in_progress' ? 'working' : undefined);
    touch(item.assignee, undefined, isOpen(item.status) ? 'waiting' : undefined);
    touch(item.createdBy, item.createdAt);
    for (const c of item.comments ?? []) touch(c.author, c.createdAt);
  }
  return [...byKey.values()].sort(
    (a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || a.name.localeCompare(b.name),
  );
}

/** Whether this Pharos is reachable, the last agent connection, and the agents at work in it. */
export function AgentsPage() {
  const { data, connectionMode, sseConnected } = useWorkspace();
  const connection = useAgentConnection();
  const health = useServerHealth();
  const nowMs = useNowTick();
  const agents = agentsInWorkspace(data);
  const state = useConnectionState(connectionMode, sseConnected);
  const last = connection.state === 'ready' ? connection.value : null;
  const toolCount = health.state === 'ready' ? health.value.toolCount : undefined;

  const activeProjects = useMemo(
    () => new Map(data.projects.filter((p) => !p.archivedAt).map((p) => [p.id, p.name])),
    [data.projects],
  );
  const activeClaims = useMemo(
    () =>
      data.items
        .filter((i) => !i.archivedAt && Boolean(i.claimedBy) && activeProjects.has(i.projectId))
        .map((item) => ({
          item,
          ageInfo: getClaimAgeInfo(item.claimedAt, nowMs),
          projectName: activeProjects.get(item.projectId) ?? item.projectId,
        }))
        .sort((a, b) => {
          const staleDiff = Number(Boolean(b.ageInfo?.stale)) - Number(Boolean(a.ageInfo?.stale));
          if (staleDiff !== 0) return staleDiff;
          return (a.item.claimedAt ?? '').localeCompare(b.item.claimedAt ?? '');
        }),
    [data.items, activeProjects, nowMs],
  );

  return (
    <MorePage
      title="Connected agents"
      count={agents.length}
      countTitle={`${agents.length} agents in this workspace`}
    >
      <MoreSection
        title="This Pharos"
        side={<LoadSign state={connection.state === 'error' ? 'error' : connection.state} />}
      >
        <MoreRow
          icon={<ConnectionDot state={state} />}
          label="Server"
          value={CONNECTION_WORD[state]}
          dataAttrs={{ 'data-agents': 'server' }}
        />
        {toolCount !== undefined && (
          <MoreRow
            icon={<Wrench className="h-4 w-4" />}
            label="Agent tools"
            value={<span className="tabular" data-count="tools">{toolCount}</span>}
            dataAttrs={{ 'data-agents': 'tools' }}
          />
        )}
        {connectionMode === 'server' && (
          <MoreRow
            icon={<Plug className="h-4 w-4" />}
            label="Last connected"
            dataAttrs={{ 'data-agents': 'last' }}
            value={
              last?.lastConnectedAt ? (
                <span title={formatClaimTime(last.lastConnectedAt)}>
                  <span style={{ color: 'var(--ink)' }} data-agent-client="">
                    {last.client ?? 'An agent'}
                  </span>{' '}
                  · {formatRelativeTime(last.lastConnectedAt)}
                </span>
              ) : connection.state === 'ready' ? (
                'None yet'
              ) : undefined
            }
            actions={
              connection.state === 'ready' && !last?.lastConnectedAt ? (
                <Link
                  to="/settings#connect"
                  title="Open Settings: connect an agent"
                  aria-label="Open Settings: connect an agent"
                  className="ph-icon-btn"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              ) : undefined
            }
          />
        )}
      </MoreSection>

      {activeClaims.length > 0 && (
        <MoreSection
          title="Active claims"
          side={
            <span className="tabular text-small font-normal" style={{ color: 'var(--mute)' }}>
              {activeClaims.length}
            </span>
          }
        >
          {activeClaims.map(({ item, ageInfo, projectName }) => {
            const stale = Boolean(ageInfo?.stale);
            const ageText = item.claimedAt ? formatRelativeTime(item.claimedAt) : 'Active';
            return (
              <div
                key={item.id}
                data-active-claim={item.id}
                data-claim-stale={stale ? '1' : undefined}
                className="flex min-h-11 items-center gap-3 py-1.5 text-body"
              >
                <PersonMark name={item.claimedBy!} agent size="md" />
                <div className="min-w-0 flex-1">
                  <Link
                    to={taskHref(item)}
                    className="block truncate font-semibold no-underline hover:underline"
                    style={{ color: 'var(--ink)' }}
                  >
                    {item.title}
                  </Link>
                  <div className="truncate text-small" style={{ color: 'var(--mute)' }}>
                    {item.claimedBy} · {projectName}
                  </div>
                </div>
                <span
                  className="tabular shrink-0 text-small font-semibold"
                  style={{ color: stale ? 'var(--warn)' : 'var(--mute)' }}
                  title={item.claimedAt ? `Claimed ${formatClaimTime(item.claimedAt)}` : undefined}
                >
                  {ageText}
                  {stale ? ' · stale' : ''}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <ForceReleaseControl item={item} nowMs={nowMs} ariaContext={item.title} />
                </span>
              </div>
            );
          })}
        </MoreSection>
      )}

      <MoreSection title="Agents in this workspace">
        {agents.length === 0 ? (
          <EmptyLine text="No agent has worked here yet" />
        ) : (
          agents.map((a) => (
            <div
              key={a.name}
              data-agent={a.name}
              className="flex min-h-11 items-center gap-3 py-1.5 text-body"
            >
              <PersonMark name={a.name} agent size="md" />
              <span className="min-w-0 flex-1 truncate font-semibold">{a.name}</span>
              <span
                className="tabular inline-flex w-16 shrink-0 items-center gap-1.5"
                title={`${a.working} tasks in progress`}
                aria-label={`${a.working} tasks in progress`}
                data-count="working"
              >
                <TaskStatusMark status="in_progress" />
                {a.working}
              </span>
              <span
                className="tabular inline-flex w-16 shrink-0 items-center gap-1.5"
                title={`${a.waiting} open tasks assigned`}
                aria-label={`${a.waiting} open tasks assigned`}
                data-count="assigned"
              >
                <TaskStatusMark status="open" />
                {a.waiting}
              </span>
              <span
                className="tabular inline-flex w-24 shrink-0 items-center justify-end gap-1.5 text-small"
                style={{ color: 'var(--mute)' }}
                title={a.lastSeen ? `Last seen ${formatClaimTime(a.lastSeen)}` : 'Not seen yet'}
              >
                <Clock className="h-3 w-3" aria-hidden="true" />
                {a.lastSeen ? formatRelativeTime(a.lastSeen) : '·'}
              </span>
            </div>
          ))
        )}
      </MoreSection>
    </MorePage>
  );
}
