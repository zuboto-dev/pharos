import { TrendingUp } from 'lucide-react';
import { hasStages } from '../../availability';
import type { MapViewDef } from '../../types';
import { STAGES_GRAPH_HELP, StagesGraphView } from './StagesGraphView';

/** Stage graph: release version bands, completion trajectory, and task status mix across every stage. */
const stages: MapViewDef = {
  id: 'stages',
  label: 'Stage graph',
  icon: TrendingUp,
  order: 15,
  isAvailable: hasStages,
  Component: StagesGraphView,
  canvas: true,
  highlight: true,
  help: STAGES_GRAPH_HELP,
};

export default stages;
