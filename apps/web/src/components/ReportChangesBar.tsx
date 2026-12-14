import { ArrowDown, ArrowLeft, Eye, EyeOff, History, X } from 'lucide-react';
import type { DocumentRevisionSummary, ReportRevisionDiff } from '@pharos/schema';
import { formatShortDate } from '../lib/theme';

export interface ReportChangesBarProps {
  currentRevision: number;
  initialLastViewedRevision: number | null;
  selectedCompareFrom: number;
  revisions: readonly DocumentRevisionSummary[];
  diff: ReportRevisionDiff | null;
  diffError?: string | null;
  loadingDiff: boolean;
  isUnseenUpdate: boolean;
  highlightsEnabled: boolean;
  viewingRevision: number | null;
  jumpCount: number;
  activeJumpIndex: number;
  activeJumpLabel?: string;
  jumpAnnouncement?: string;
  onToggleHighlights: () => void;
  onJumpToNextChange: () => void;
  onSelectCompareFrom: (revNum: number) => void;
  onRetryDiff?: () => void;
  onSelectViewRevision: (revNum: number | null) => void;
  onDismiss: () => void;
}

function buildChangeSummaryParts(diff: ReportRevisionDiff): string[] {
  const parts: string[] = [];
  if (diff.addedSections > 0) {
    parts.push(`${diff.addedSections} new ${diff.addedSections === 1 ? 'section' : 'sections'}`);
  }
  if (diff.modifiedSections > 0) {
    parts.push(
      `${diff.modifiedSections} updated ${diff.modifiedSections === 1 ? 'section' : 'sections'}`,
    );
  }
  if (diff.boardChanged) {
    parts.push('Board updated');
  }
  if (diff.introChanged) {
    parts.push(diff.sections.length > 0 ? 'Summary & notes' : 'Content updated');
  }
  if (diff.titleChanged) {
    parts.push('Title');
  }
  if (diff.takeawayChanged) {
    parts.push('Takeaway');
  }
  if (diff.removedSections.length > 0) {
    parts.push(
      `${diff.removedSections.length} removed ${diff.removedSections.length === 1 ? 'section' : 'sections'}`,
    );
  }
  return parts;
}

export function ReportChangesBar({
  currentRevision,
  initialLastViewedRevision,
  selectedCompareFrom,
  revisions,
  diff,
  diffError,
  loadingDiff,
  isUnseenUpdate,
  highlightsEnabled,
  viewingRevision,
  jumpCount,
  activeJumpIndex,
  activeJumpLabel,
  jumpAnnouncement,
  onToggleHighlights,
  onJumpToNextChange,
  onSelectCompareFrom,
  onRetryDiff,
  onSelectViewRevision,
  onDismiss,
}: ReportChangesBarProps) {
  const priorRevisions = revisions.filter((r) => r.revisionNumber < currentRevision);

  if (viewingRevision !== null) {
    const revMeta = revisions.find((r) => r.revisionNumber === viewingRevision);
    return (
      <section
        aria-label="Historical report snapshot"
        data-report-changes-bar="snapshot"
        className="rounded-box border px-3 py-2"
        style={{
          borderColor: 'var(--line-strong)',
          background: 'var(--surface-2)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-body">
            <History
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: 'var(--ink)' }}
              aria-hidden="true"
            />
            <span className="font-semibold" style={{ color: 'var(--ink)' }}>
              Viewing v{viewingRevision}
            </span>
            {revMeta && (
              <span className="tabular text-small" style={{ color: 'var(--mute)' }}>
                {formatShortDate(revMeta.createdAt)}
              </span>
            )}
            <span className="text-small" style={{ color: 'var(--faint)' }}>
              · Read-only snapshot
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {revisions.length > 1 && (
              <select
                aria-label="Choose report revision"
                value={`view:${viewingRevision}`}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'latest') {
                    onSelectViewRevision(null);
                  } else if (val.startsWith('view:')) {
                    const num = Number.parseInt(val.slice(5), 10);
                    if (Number.isInteger(num) && num >= 1) onSelectViewRevision(num);
                  }
                }}
                className="h-ctl-sm cursor-pointer rounded-ctl border px-2 text-small"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              >
                <option value="latest">v{currentRevision} (Latest)</option>
                {priorRevisions.map((rev) => (
                  <option key={rev.revisionNumber} value={`view:${rev.revisionNumber}`}>
                    v{rev.revisionNumber} · {formatShortDate(rev.createdAt)}
                    {rev.revisionNumber === initialLastViewedRevision ? ' (last read)' : ''}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => onSelectViewRevision(null)}
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold transition"
              style={{
                borderColor: 'var(--accent)',
                background: 'var(--card)',
                color: 'var(--accent)',
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Back to latest (v{currentRevision})
            </button>
          </div>
        </div>
      </section>
    );
  }

  const summaryParts = diff ? buildChangeSummaryParts(diff) : [];
  const compareFrom = diff?.fromRevision ?? selectedCompareFrom;
  const selectValue = `compare:${selectedCompareFrom}`;
  const showSubDetails = Boolean(
    diff && (diff.takeawayChanged || diff.removedSections.length > 0),
  );

  return (
    <section
      aria-label="What changed in this report"
      data-report-changes-bar="diff"
      className="rounded-box border border-l-2 px-3 py-2"
      style={{
        borderColor: 'var(--line)',
        borderLeftColor: 'var(--accent)',
        background: 'var(--surface-2)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span
            className="inline-block h-2 w-2 shrink-0"
            style={{ background: 'var(--accent)' }}
            aria-hidden="true"
          />
          <span className="text-body font-semibold" style={{ color: 'var(--ink)' }}>
            {isUnseenUpdate
              ? 'Updated since your last read'
              : `Changes from v${compareFrom} to v${currentRevision}`}
          </span>
          {isUnseenUpdate && (
            <span className="tabular text-small" style={{ color: 'var(--faint)' }}>
              v{compareFrom} → v{currentRevision}
            </span>
          )}
          {loadingDiff ? (
            <span className="text-small" style={{ color: 'var(--mute)' }}>
              · Comparing revisions…
            </span>
          ) : diffError ? (
            <span className="inline-flex items-center gap-2 text-small" style={{ color: 'var(--danger)' }}>
              <span>· {diffError}</span>
              {onRetryDiff && (
                <button
                  type="button"
                  onClick={onRetryDiff}
                  className="cursor-pointer underline font-semibold"
                  style={{ color: 'var(--accent)' }}
                >
                  Retry
                </button>
              )}
            </span>
          ) : diff && summaryParts.length > 0 ? (
            <span className="text-small" style={{ color: 'var(--mute)' }}>
              · {summaryParts.join(' · ')}
            </span>
          ) : diff && !diff.hasChanges ? (
            <span className="text-small" style={{ color: 'var(--mute)' }}>
              · No visible content changes between v{diff.fromRevision} and v{diff.toRevision}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {diff?.hasChanges && jumpCount > 0 && (
            <button
              type="button"
              onClick={onJumpToNextChange}
              data-jump-to-change=""
              aria-label={
                activeJumpIndex >= 0 && activeJumpLabel
                  ? `Next change (${activeJumpIndex + 1} of ${jumpCount}): ${activeJumpLabel}`
                  : `Jump to change (${jumpCount} total)`
              }
              title={
                activeJumpIndex >= 0 && activeJumpLabel
                  ? `Currently on ${activeJumpLabel} — click for next change`
                  : 'Jump to the first updated section or block'
              }
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2 text-small font-semibold transition"
              style={{
                borderColor: 'var(--accent)',
                background: 'var(--card)',
                color: 'var(--accent)',
              }}
            >
              <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{activeJumpIndex >= 0 ? 'Next change' : 'Jump to change'}</span>
              <span className="tabular" style={{ color: 'var(--mute)' }}>
                {activeJumpIndex >= 0 ? `${activeJumpIndex + 1}/${jumpCount}` : jumpCount}
              </span>
            </button>
          )}
          <span className="sr-only" role="status" aria-live="polite">
            {jumpAnnouncement ?? ''}
          </span>

          {diff?.hasChanges && (
            <button
              type="button"
              onClick={onToggleHighlights}
              aria-pressed={highlightsEnabled}
              data-toggle-change-highlights=""
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2 text-small font-semibold transition"
              style={{
                borderColor: highlightsEnabled ? 'var(--accent)' : 'var(--line-strong)',
                background: highlightsEnabled ? 'var(--accent)' : 'var(--card)',
                color: highlightsEnabled ? 'var(--bg)' : 'var(--ink)',
              }}
            >
              {highlightsEnabled ? (
                <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>Highlight updates</span>
            </button>
          )}

          {priorRevisions.length > 0 && (
            <select
              aria-label="Compare or open revision"
              data-revision-select=""
              value={selectValue}
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith('compare:')) {
                  const num = Number.parseInt(val.slice(8), 10);
                  if (Number.isInteger(num) && num >= 1) onSelectCompareFrom(num);
                } else if (val.startsWith('view:')) {
                  const num = Number.parseInt(val.slice(5), 10);
                  if (Number.isInteger(num) && num >= 1) onSelectViewRevision(num);
                }
              }}
              className="h-ctl-sm cursor-pointer rounded-ctl border px-2 text-small"
              style={{
                borderColor: 'var(--line-control)',
                background: 'var(--card)',
                color: 'var(--ink)',
              }}
            >
              <optgroup label={`Compare with latest (v${currentRevision})`}>
                {priorRevisions.map((rev) => (
                  <option key={`cmp-${rev.revisionNumber}`} value={`compare:${rev.revisionNumber}`}>
                    Since v{rev.revisionNumber} · {formatShortDate(rev.createdAt)}
                    {rev.revisionNumber === initialLastViewedRevision ? ' (last read)' : ''}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Open read-only snapshot">
                {priorRevisions.map((rev) => (
                  <option key={`view-${rev.revisionNumber}`} value={`view:${rev.revisionNumber}`}>
                    View v{rev.revisionNumber} ({formatShortDate(rev.createdAt)})
                  </option>
                ))}
              </optgroup>
            </select>
          )}

          <button
            type="button"
            onClick={onDismiss}
            title="Dismiss update summary"
            aria-label="Dismiss update summary"
            data-dismiss-changes-bar=""
            className="ph-icon-btn w-ctl-sm px-0"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {showSubDetails && diff && (
        <div
          className="mt-2 space-y-1 border-t pt-2 text-small"
          style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
        >
          {diff.takeawayChanged && diff.currentTakeaway && (
            <p className="m-0">
              <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                Takeaway updated:
              </span>{' '}
              {diff.currentTakeaway}
              {diff.previousTakeaway && (
                <span style={{ color: 'var(--faint)' }}> (was: {diff.previousTakeaway})</span>
              )}
            </p>
          )}
          {diff.removedSections.length > 0 && (
            <p className="m-0">
              <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                Removed {diff.removedSections.length === 1 ? 'section' : 'sections'}:
              </span>{' '}
              {diff.removedSections.join(', ')}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
