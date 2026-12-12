import { ChartGantt } from 'lucide-react';
import { hasDates } from '../../availability';
import type { MapViewDef } from '../../types';
import { TIMELINE_HELP, TimelineView } from './TimelineView';

/** Timeline: when things were done and when they are due, on a date line in Central time. */
const timeline: MapViewDef = {
  id: 'timeline',
  label: 'Timeline',
  icon: ChartGantt,
  order: 50,
  isAvailable: hasDates,
  Component: TimelineView,
  canvas: true,
  help: TIMELINE_HELP,
};

export default timeline;
