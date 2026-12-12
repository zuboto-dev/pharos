/**
 * The project map. Its parts live in `components/map/`: the frame (bar, view dropdown, panel,
 * shared selection), the camera, and one folder per view (`views/<id>/`). This file keeps the
 * old name for the pages and tests that import it.
 */
export { MapFrame as SensecapeRoadmap, type MapFrameProps as SensecapeRoadmapProps } from './map/MapFrame';
export { LIST_W, MAP_LIST_KEY } from './map/views/plan/PlanView';
export { BOX_MIN_H, LAYER_FADE_MS, LOCATE_MS, normalBoxHeight } from './map/ui';
export type { MapLayer } from '../lib/mapDepth';
