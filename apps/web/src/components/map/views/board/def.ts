import { createElement, type ComponentType } from 'react';
import { LayoutDashboard } from 'lucide-react';
import type { MapViewDef, MapViewProps } from '../../types';
import { BOARD_HELP, BoardView } from './BoardView';

/**
 * A board is not a folder view (this folder has no index.ts, so the registry does not list it as
 * one): each board an agent made becomes a view of its own, `board:<report id>`, listed under
 * "Boards made by agents" in the dropdown.
 */
export const BOARD_VIEW_PREFIX = 'board:';

/** One component per board, kept, so a new render never mounts the board again. */
const components = new Map<string, ComponentType<MapViewProps>>();

function componentFor(docId: string): ComponentType<MapViewProps> {
  let c = components.get(docId);
  if (!c) {
    const Board = (props: MapViewProps) => createElement(BoardView, { ...props, docId });
    Board.displayName = `Board(${docId})`;
    components.set(docId, Board);
    c = Board;
  }
  return c;
}

/** The view that draws one board. */
export function boardViewDef(board: { id: string; title: string }): MapViewDef {
  return {
    id: `${BOARD_VIEW_PREFIX}${board.id}`,
    label: board.title,
    icon: LayoutDashboard,
    order: 1000,
    isAvailable: () => true,
    Component: componentFor(board.id),
    canvas: true,
    help: BOARD_HELP,
  };
}
