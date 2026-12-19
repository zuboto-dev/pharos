import { parseAgentIdentity, type AttachedFile, type WorkspaceData } from '@pharos/schema';

/**
 * The agents a comment can be for. `value` is the comment's `to`, exactly as agents read it in
 * list_inbox (forAgent "claude", "gemini", "codex"; "all" reaches every agent but its author).
 */
export const AGENTS = [
  { value: 'claude', name: 'Claude' },
  { value: 'gemini', name: 'Gemini' },
  { value: 'codex', name: 'Codex' },
  { value: 'all', name: 'Any agent' },
] as const;

export type AgentValue = (typeof AGENTS)[number]['value'];

/** "Claude", "Any agent", "Otopus"; an unknown name is shown as written. */
export function agentName(to: string): string {
  const known = AGENTS.find((a) => a.value === to.trim().toLowerCase());
  if (known) return known.name;
  return parseAgentIdentity(to).groupDisplayName;
}

/** The words for a comment addressed to an agent: "For Claude", "For any agent". */
export function agentLabel(to: string): string {
  const known = AGENTS.find((a) => a.value === to.trim().toLowerCase());
  if (!known) return `For ${parseAgentIdentity(to).groupDisplayName}`;
  return known.value === 'all' ? 'For any agent' : `For ${known.name}`;
}

/** Where a comment is posted: the thread of one task, report or decision. */
export interface ThreadTarget {
  kind: 'item' | 'document' | 'decision';
  id: string;
}

/**
 * The thread a file's comment goes to: the first report (in workspace order) that lists the
 * file as a source, else the first task that lists it as evidence. A file that belongs to
 * neither has no thread.
 */
export function fileParent(
  data: Pick<WorkspaceData, 'documents' | 'items'>,
  file: Pick<AttachedFile, 'id' | 'projectId'>,
): (ThreadTarget & { title: string }) | null {
  const doc = data.documents.find(
    (d) => d.projectId === file.projectId && d.sourceFileIds.includes(file.id),
  );
  if (doc) return { kind: 'document', id: doc.id, title: doc.title };
  const item = data.items.find(
    (i) => i.projectId === file.projectId && i.evidenceFileIds.includes(file.id),
  );
  if (item) return { kind: 'item', id: item.id, title: item.title };
  return null;
}
