import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { AttachedFile, Decision, Item, PharosDocument, Project, Stage } from '@pharos/schema';

/**
 * The project map hosts one view at a time (Plan, List, and the views other builders add). Each
 * view lives in its own folder, `components/map/views/<id>/`, whose `index.ts` default-exports a
 * `MapViewDef`. The registry finds every folder by itself, so adding a view never edits a shared
 * list. See `registry.ts`.
 */

/** Everything one project has, as the map draws it (archived tasks already left out unless shown). */
export interface MapData {
  project: Project;
  stages: Stage[];
  items: MapItem[];
  documents: MapDocument[];
  decisions: MapDecision[];
  files: AttachedFile[];
}
/** A task with its link lists always present. */
export type MapItem = Item & {
  dependsOnItemIds: string[];
  relatedDocumentIds: string[];
  evidenceFileIds: string[];
};
export type MapDocument = PharosDocument & { sourceFileIds: string[] };
export type MapDecision = Decision & { sourceFileIds: string[] };

/**
 * The one thing shown in the side panel, shared by every view: a switch keeps it, and the new view
 * outlines it and brings it into sight. A decision is shown through the address (?decision=<id>)
 * instead, see `openDecision`. A report has no panel: its home is its page, see `openReport`.
 */
export type MapSelection =
  | { kind: 'stage'; id: string }
  | { kind: 'item'; id: string }
  | { kind: 'decision'; id: string }
  | { kind: 'file'; id: string };

/** "Highlight" in the map bar's options: the rest is dimmed. */
export type MapHighlight = 'all' | 'blockers' | 'deadlines' | 'decisions' | 'reports';

/** What the frame hands to the view that is on. */
export interface MapViewProps {
  data: MapData;
  /** "Changed since I last looked": the sets, and whether the bar's filter is on. */
  changed: {
    since?: string;
    itemIds?: ReadonlySet<string>;
    docIds?: ReadonlySet<string>;
    decisionIds?: ReadonlySet<string>;
  };
  onlyChanged: boolean;
  highlight: MapHighlight;
  /** Archived tasks: shown or not (a toggle in the List view's bar); `count` of them. */
  archived: { shown: boolean; count: number; toggle: () => void };

  /** The shared selection and the panel. */
  selected: MapSelection | null;
  /** Shows a thing in the panel (null closes it); an open decision gives way to it. */
  select: (node: MapSelection | null) => void;
  /** Sets the selection without touching the address (for a view that changes the address itself). */
  setSelected: (node: MapSelection | null) => void;
  /** Opens a report's page in the Library (/projects/<id>/docs/<docId>); a report never shows in the panel. */
  openReport: (docId: string) => void;
  /** The decision shown in the panel through ?decision=<id>, if any. */
  openDecision?: MapDecision;
  /** Opens a task's home and asks the view to go to it (a click on a task inside the panel). */
  openTask: (taskId: string) => void;
  /** The last `openTask`: the view goes to that task (a new seq asks again). */
  enterRequest?: { id: string; seq: number };

  /** A task asked for from outside the map (a link, the Inbox); a new seq asks again. */
  taskRequest?: { id: string; seq: number };
  /** The view was just switched to (not the page opening): show the selection where it is now. */
  arrivedBySwitch: boolean;

  /** The box: its width and height on screen, and whether it covers the whole window. */
  box: { width: number; height: number };
  fullScreen: boolean;
  /** How wide the panel over the box is now (0 when closed). */
  panelWidth: number;

  /** Places in the map bar for the view's own controls (render into them with a portal). */
  bar: { left: HTMLElement | null; right: HTMLElement | null };
}

export interface MapViewDef {
  /** Kept in the address (?view=<id>) and in the browser; never shown. */
  id: string;
  /** Shown in the view dropdown: plain words. */
  label: string;
  icon: LucideIcon;
  /** Place in the dropdown, low first: Plan 10, Dependencies 20, Evidence 30, People 40, Timeline 50, Workflow 60, List 90. */
  order: number;
  /** Whether this project has the data the view draws (see `availability.ts`). */
  isAvailable: (data: MapData) => boolean;
  Component: ComponentType<MapViewProps>;
  /** A drawn map in the box (panel over its right side, full screen allowed); false: a page that scrolls, the panel beside it. */
  canvas: boolean;
  /** The view uses the bar's Highlight options. */
  highlight?: boolean;
  /** The view answers "show me where" (?find=<kind>:<id>); otherwise the map switches to Plan for it. */
  handlesFind?: boolean;
  /** The info button's tooltip; or `Info` for a button of the view's own. */
  help?: string;
  Info?: ComponentType;
}
