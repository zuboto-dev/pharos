import type { Decision } from '@pharos/schema';

/**
 * Pharos ticks an owner note when the owner answers the decision it points to (the server's rule
 * in answerDecision, deferDecision, declineDecision and ask_decision). The note keeps only
 * resolvedBy 'pharos', so the thread finds the decision again by the same rule: the decision whose
 * own thread it is, a decision named in its words (id or exact title), or the decision tied to
 * the report it sits on. Among several, the one answered at the moment the note was ticked wins.
 */
export const AUTO_RESOLVER = 'pharos';

export function answeredDecisionFor(
  target: { kind: 'item' | 'document' | 'decision'; id: string },
  comment: { body: string; decisionId?: string; resolvedAt?: string; resolvedBy?: string },
  decisions: readonly Decision[],
): Decision | undefined {
  if (comment.resolvedBy !== AUTO_RESOLVER || !comment.resolvedAt) return undefined;
  const answered = decisions.filter((d) => d.status !== 'open');
  if (comment.decisionId) {
    return answered.find((d) => d.id === comment.decisionId);
  }
  const points = (d: Decision) => {
    if (target.kind === 'decision') return d.id === target.id;
    const title = d.title.trim();
    if (comment.body.includes(d.id) || (title.length > 0 && comment.body.includes(title))) {
      return true;
    }
    return target.kind === 'document' && d.documentId === target.id;
  };
  const matches = answered.filter(points);
  return matches.find((d) => d.updatedAt === comment.resolvedAt) ?? matches[0];
}

/** The tooltip on a note Pharos ticked. */
export function answeredTooltip(decision: Pick<Decision, 'title'>): string {
  return `Done when you answered '${decision.title}'`;
}
