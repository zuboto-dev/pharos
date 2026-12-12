import { Columns3 } from 'lucide-react';
import { hasStages } from '../../availability';
import type { MapViewDef } from '../../types';
import { PLAN_HELP, PlanView } from './PlanView';

const plan: MapViewDef = {
  id: 'plan',
  label: 'Plan',
  icon: Columns3,
  order: 10,
  isAvailable: hasStages,
  Component: PlanView,
  canvas: true,
  highlight: true,
  handlesFind: true,
  help: PLAN_HELP,
};

export default plan;
