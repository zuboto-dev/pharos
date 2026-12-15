import { Rocket } from 'lucide-react';
import { hasDeploymentsView } from '../../availability';
import type { MapViewDef } from '../../types';
import { DEPLOYMENTS_HELP, DeploymentsView } from './DeploymentsView';

/** Deployments: Local (Dev, Stage) and Remote (Dev, Stage, Production) pipeline status & versions. */
const deployments: MapViewDef = {
  id: 'deployments',
  label: 'Deployments',
  icon: Rocket,
  order: 18,
  isAvailable: hasDeploymentsView,
  Component: DeploymentsView,
  canvas: true,
  help: DEPLOYMENTS_HELP,
};

export default deployments;
