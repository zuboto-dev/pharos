import { ArrowRight, FileText, MessageSquareText } from 'lucide-react';
import { Link } from 'react-router';
import type { PharosDocument } from '@pharos/schema';
import { BigPicture } from './DecisionDetails';

/**
 * A report in the project page's side panel: its picture (or a preview card), its first
 * lines, a link to read it and its comment count. The report itself is read on its own page.
 */
export function ReportSummary({ doc }: { doc: PharosDocument }) {
  const path = `/projects/${doc.projectId}/docs/${doc.id}`;
  const comments = (doc.comments ?? []).length;
  const commentWord = `${comments} ${comments === 1 ? 'comment' : 'comments'}`;
  return (
    <div className="space-y-4 px-4 py-4" data-report-summary={doc.id}>
      <BigPicture doc={doc} />
      <p className="line-clamp-3 text-body leading-relaxed" data-report-summary-lines>
        {doc.takeaway}
      </p>
      <div className="flex items-center gap-2">
        <Link
          to={path}
          className="flex h-ctl min-w-0 flex-1 items-center justify-between gap-2 rounded-ctl border px-2.5 text-body font-normal text-inherit no-underline transition hover:border-[var(--accent)]"
          style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            Open report
          </span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
        </Link>
        <Link
          to={`${path}#comments`}
          title={commentWord}
          aria-label={commentWord}
          data-report-comment-count={comments}
          className="ph-icon-btn tabular h-ctl gap-1 no-underline"
          style={{ display: 'inline-flex', alignItems: 'center' }}
        >
          <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-small font-semibold">{comments}</span>
        </Link>
      </div>
    </div>
  );
}
