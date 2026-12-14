import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Map as MapIcon } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import type { PharosDocument } from '@pharos/schema';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { useWorkspace } from '../../../../state/workspace';
import { BoardDrawing, BoardLegend } from './BoardDrawing';
import { BOARD_VIEW_PREFIX } from './def';
import { BOARD_TOP, isBoardReport, layoutBoard, parseBoardFromDocument, resolveBoard, type BoardRef, type BoardTone } from './board';

/**
 * On a board's report page: the same drawing as on the map, fitted to the column, with a link to
 * open it on the map. Draws nothing for a report that is not a board.
 */
export function BoardOnReport({ doc }: { doc: PharosDocument }) {
  const { data, openFilePreview, connectionMode, loadDocumentHtml } = useWorkspace();
  const navigate = useNavigate();
  const decisionPanel = useDecisionParam();
  const boardDoc = isBoardReport(doc);
  useEffect(() => {
    if (boardDoc && !doc.boardJson && doc.htmlOmitted && !doc.html && connectionMode === 'server') {
      void loadDocumentHtml(doc.id);
    }
  }, [boardDoc, doc.id, doc.boardJson, doc.htmlOmitted, doc.html, connectionMode, loadDocumentHtml]);
  const parsed = useMemo(() => (boardDoc ? parseBoardFromDocument(doc) : null), [boardDoc, doc]);
  const board = parsed?.ok ? parsed.board : null;
  const src = useMemo(() => {
    const mine = <T extends { projectId: string }>(rows: T[]) => rows.filter((r) => r.projectId === doc.projectId);
    const stages = mine(data.stages);
    return {
      items: mine(data.items),
      documents: mine(data.documents),
      decisions: mine(data.decisions),
      files: mine(data.files),
      stageNames: new Map(stages.map((s) => [s.id, s.title.split(' · ')[0]!.trim()])),
    };
  }, [data, doc.projectId]);
  const nodes = useMemo(() => (board ? resolveBoard(board, src) : []), [board, src]);
  const layout = useMemo(() => (board ? layoutBoard(board) : null), [board]);
  const tones = useMemo(() => new Set<BoardTone>(nodes.map((n) => n.tone)), [nodes]);

  // Fitted to the column, never larger than its own size
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [board]);

  if (!parsed) return null;
  const mapLink = `/projects/${encodeURIComponent(doc.projectId)}?view=${encodeURIComponent(`${BOARD_VIEW_PREFIX}${doc.id}`)}`;

  const open = (ref: BoardRef) => {
    const project = `/projects/${encodeURIComponent(doc.projectId)}`;
    if (ref.kind === 'task') navigate(`${project}?task=${encodeURIComponent(ref.id)}`);
    else if (ref.kind === 'report') navigate(`${project}/docs/${encodeURIComponent(ref.id)}`);
    else if (ref.kind === 'file') openFilePreview(ref.id);
    else decisionPanel.open(ref.id);
  };

  const scale = layout && width > 0 ? Math.min(1, width / layout.width) : 1;
  return (
    <section aria-label="Board" data-board-report={doc.id} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <BoardLegend tones={tones} />
        <Link
          to={mapLink}
          data-board-map-link=""
          title="Open this board on the project map"
          className="inline-flex shrink-0 items-center gap-1.5 text-small font-semibold hover:underline"
          style={{ color: 'var(--accent)' }}
        >
          <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
          Open on the map
        </Link>
      </div>
      <div ref={wrapRef} className="w-full overflow-hidden border-y py-4" style={{ borderColor: 'var(--line)' }}>
        {board && layout ? (
          // The map keeps room above the boxes for the board's name; the page has its own title
          <div className="relative" style={{ width: layout.width * scale, height: (layout.height - BOARD_TOP) * scale }}>
            <div
              className="absolute left-0 top-0"
              data-board-plane=""
              style={{
                width: layout.width,
                height: layout.height,
                transform: `scale(${scale}) translateY(-${BOARD_TOP}px)`,
                transformOrigin: '0 0',
              }}
            >
              <BoardDrawing board={board} nodes={nodes} layout={layout} onOpen={open} />
            </div>
          </div>
        ) : (
          <span role="img" data-board-problem="" title={parsed.ok ? '' : parsed.reason} aria-label={parsed.ok ? '' : parsed.reason} style={{ color: 'var(--faint)' }}>
            <CircleAlert className="h-5 w-5" aria-hidden="true" />
          </span>
        )}
      </div>
    </section>
  );
}
