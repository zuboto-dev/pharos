import { useId } from 'react';
import {
  AlertTriangle,
  Check,
  Circle,
  CircleHelp,
  CirclePause,
  Clock,
  FileText,
  Flag,
  Paperclip,
  Unlink,
} from 'lucide-react';
import { ChangedMark } from '../../../Marks';
import {
  boardEdgeMid,
  boardEdgePath,
  type Board,
  type BoardEdgeStyle,
  type BoardLayout,
  type BoardRef,
  type BoardTone,
  type ResolvedNode,
} from './board';

/**
 * One board drawn at its own size: the lines, then the boxes. Used on the map (inside the
 * camera's plane) and on the board's report page (scaled to the column). A box that points to a
 * task, decision, report or file reads that thing's state now, so the board stays current.
 */

const EDGE_LOOK: Record<BoardEdgeStyle, { stroke: string; width: number; dash?: string }> = {
  plain: { stroke: 'var(--line-control)', width: 1.25 },
  strong: { stroke: 'var(--ink)', width: 1.5 },
  dashed: { stroke: 'var(--line-control)', width: 1.25, dash: '4 3' },
};

/** The colour on a box's top edge, the same marks as the plan's cards. */
function topEdge(r: ResolvedNode): React.CSSProperties {
  switch (r.tone) {
    case 'done':
      return { borderTopColor: 'var(--line-strong)' };
    case 'blocked':
      return { borderTopColor: 'var(--danger)' };
    case 'progress':
      return { borderTopColor: 'var(--accent)' };
    case 'waiting':
      return r.open?.kind === 'decision'
        ? { borderTopColor: 'var(--warn)' }
        : { borderTopColor: 'var(--ink)', borderTopStyle: 'dashed' };
    case 'report':
    case 'file':
      return { borderTopColor: 'var(--line-strong)' };
    default:
      return { borderTopColor: 'var(--ink)' };
  }
}

function ToneIcon({ r }: { r: ResolvedNode }) {
  const cls = 'h-3.5 w-3.5 shrink-0';
  if (r.open?.kind === 'decision')
    return <CircleHelp className={cls} style={{ color: r.tone === 'waiting' ? 'var(--warn)' : 'var(--mute)' }} aria-hidden="true" />;
  switch (r.tone) {
    case 'done':
      return <Check className={cls} style={{ color: 'var(--ok)' }} aria-hidden="true" />;
    case 'blocked':
      return <AlertTriangle className={cls} style={{ color: 'var(--danger)' }} aria-hidden="true" />;
    case 'waiting':
      return <CirclePause className={cls} style={{ color: 'var(--ink)' }} aria-hidden="true" />;
    case 'progress':
      return <Clock className={cls} style={{ color: 'var(--accent)' }} aria-hidden="true" />;
    case 'report':
      return <FileText className={cls} style={{ color: 'var(--mute)' }} aria-hidden="true" />;
    case 'file':
      return <Paperclip className={cls} style={{ color: 'var(--mute)' }} aria-hidden="true" />;
    case 'broken':
      return <Unlink className={cls} style={{ color: 'var(--faint)' }} aria-hidden="true" />;
    case 'goal':
      return <Flag className={cls} style={{ color: 'var(--ink)' }} aria-hidden="true" />;
    default:
      return <Circle className="h-3 w-3 shrink-0" style={{ color: 'var(--faint)' }} aria-hidden="true" />;
  }
}

export interface BoardDrawingProps {
  board: Board;
  nodes: readonly ResolvedNode[];
  layout: BoardLayout;
  /** The key (`task:<id>`, …) of what is open in the panel, outlined. */
  selectedKey?: string | null;
  onOpen: (ref: BoardRef) => void;
  /** Whether a click should go through (false right after a drag on the map). */
  canClick?: () => boolean;
  /** "Changed since I last looked": the mark, and whether the rest is dimmed. */
  changed?: (key: string) => boolean;
  changedTip?: string;
  dimUnchanged?: boolean;
}

/** The lines and boxes of one board, placed absolutely inside a box of `layout`'s size. */
export function BoardDrawing({
  board,
  nodes,
  layout,
  selectedKey,
  onOpen,
  canClick,
  changed,
  changedTip,
  dimUnchanged,
}: BoardDrawingProps) {
  const markerId = `board-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const byId = new Map(nodes.map((r) => [r.node.id, r]));
  const isChanged = (r: ResolvedNode | undefined) => Boolean(r?.pick && changed?.(r.pick));
  const dim = (r: ResolvedNode | undefined) => Boolean(dimUnchanged && !isChanged(r));

  return (
    <>
      <svg
        className="pointer-events-none absolute left-0 top-0 overflow-visible"
        width={layout.width}
        height={layout.height}
        aria-hidden="true"
      >
        <defs>
          {(Object.keys(EDGE_LOOK) as BoardEdgeStyle[]).map((k) => (
            <marker
              key={k}
              id={`${markerId}-${k}`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" style={{ fill: EDGE_LOOK[k].stroke }} />
            </marker>
          ))}
        </defs>
        {board.edges.map((e) => {
          const a = layout.boxes.get(e.from);
          const b = layout.boxes.get(e.to);
          if (!a || !b) return null;
          const look = EDGE_LOOK[e.style];
          const faded = dimUnchanged && dim(byId.get(e.from)) && dim(byId.get(e.to));
          return (
            <path
              key={`${e.from}>${e.to}`}
              data-board-edge={`${e.from}>${e.to}`}
              data-board-edge-style={e.style}
              d={boardEdgePath(a, b, board.direction)}
              fill="none"
              style={{ stroke: look.stroke, opacity: faded ? 0.28 : 1 }}
              strokeWidth={look.width}
              strokeDasharray={look.dash}
              markerEnd={`url(#${markerId}-${e.style})`}
            />
          );
        })}
      </svg>

      {board.edges.map((e) => {
        const a = layout.boxes.get(e.from);
        const b = layout.boxes.get(e.to);
        if (!e.label || !a || !b) return null;
        const m = boardEdgeMid(a, b, board.direction);
        return (
          <span
            key={`l:${e.from}>${e.to}`}
            data-board-edge-label={`${e.from}>${e.to}`}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap px-1 text-small"
            style={{ left: m.x, top: m.y, background: 'var(--bg)', color: 'var(--mute)' }}
          >
            {e.label}
          </span>
        );
      })}

      {nodes.map((r) => {
        const box = layout.boxes.get(r.node.id);
        if (!box) return null;
        const at = { left: box.x, top: box.y, width: box.w, height: box.h };
        const common = {
          'data-board-node': r.node.id,
          'data-board-tone': r.tone,
          title: r.tip,
        };
        if (r.tone === 'label' || r.tone === 'goal') {
          const goal = r.tone === 'goal';
          return (
            <div
              key={r.node.id}
              {...common}
              data-board-label=""
              data-map-card=""
              className={`absolute flex items-center gap-1.5 px-2 text-small ${goal ? 'border-2 font-semibold' : 'font-normal'}`}
              style={{ ...at, color: 'var(--ink)', borderColor: goal ? 'var(--ink)' : undefined, opacity: dimUnchanged ? 0.28 : 1 }}
            >
              {goal && <ToneIcon r={r} />}
              <span className="min-w-0 flex-1 truncate">{r.title}</span>
            </div>
          );
        }
        if (r.tone === 'broken') {
          return (
            <div
              key={r.node.id}
              {...common}
              role="img"
              aria-label={r.tip}
              data-board-broken=""
              data-map-card=""
              className="absolute flex flex-col justify-center gap-0.5 border border-dashed px-2 text-small"
              style={{ ...at, borderColor: 'var(--line-strong)', color: 'var(--faint)', opacity: dimUnchanged ? 0.28 : 1 }}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ToneIcon r={r} />
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
              </span>
              {r.sub && <span className="min-w-0 truncate pl-5">{r.sub}</span>}
            </div>
          );
        }
        const isSelected = Boolean(selectedKey && r.pick === selectedKey);
        const done = r.tone === 'done';
        return (
          <button
            key={r.node.id}
            type="button"
            {...common}
            aria-label={r.tip}
            data-plan-pick={r.pick}
            data-board-ref={r.pick}
            data-map-card=""
            data-selected={isSelected ? '' : undefined}
            onClick={(ev) => {
              ev.stopPropagation();
              if (canClick && !canClick()) return;
              if (r.open) onOpen(r.open);
            }}
            className="absolute flex cursor-pointer flex-col justify-center gap-0.5 border border-t-2 px-2 text-left text-small hover:border-[var(--accent)]"
            style={{
              ...at,
              background: 'var(--card)',
              borderColor: 'var(--line)',
              ...topEdge(r),
              outline: isSelected ? '2px solid var(--accent)' : undefined,
              zIndex: isSelected ? 2 : undefined,
              opacity: dim(r) ? 0.28 : 1,
            }}
          >
            <span className={`flex w-full min-w-0 items-center gap-1.5 ${done ? 'font-normal' : 'font-semibold'}`} style={{ color: done ? 'var(--mute)' : 'var(--ink)' }}>
              <ToneIcon r={r} />
              <span className="min-w-0 flex-1 truncate">{r.title}</span>
              {isChanged(r) && changedTip && <ChangedMark title={changedTip} />}
            </span>
            {r.sub && (
              <span className="w-full min-w-0 truncate pl-5 font-normal" style={{ color: 'var(--faint)' }}>
                {r.sub}
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}

/** What the marks mean: the same squares the other views use, and the dashed box of a lost link. */
export function BoardLegend({ tones }: { tones: ReadonlySet<BoardTone> }) {
  const square = (look: React.CSSProperties) => <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0" style={look} />;
  const entries: Array<[BoardTone, React.ReactNode, string]> = [
    ['blocked', square({ background: 'var(--danger)' }), 'blocked'],
    ['progress', square({ background: 'var(--accent)' }), 'in progress'],
    ['waiting', square({ border: '1px dashed var(--ink)' }), 'waits'],
    ['open', square({ border: '1px solid var(--ink)', background: 'var(--card)' }), 'not done'],
    ['done', square({ background: 'var(--mute)' }), 'done'],
    ['broken', square({ border: '1px dashed var(--line-strong)' }), 'link to nothing'],
  ];
  const shown = entries.filter(([t]) => tones.has(t));
  if (shown.length === 0) return null;
  return (
    <div data-board-legend="" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small" style={{ color: 'var(--mute)' }}>
      {shown.map(([t, mark, word]) => (
        <span key={t} className="inline-flex items-center gap-1.5">
          {mark}
          {word}
        </span>
      ))}
    </div>
  );
}
