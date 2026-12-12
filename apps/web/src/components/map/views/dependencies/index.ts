import { Waypoints } from 'lucide-react';
import { hasDependencies } from '../../availability';
import type { MapViewDef } from '../../types';
import { DEPENDENCIES_HELP, DependenciesView } from './DependenciesView';

/** Dependencies: tasks joined by "waits on" links; there when a task waits on another task. */
const dependencies: MapViewDef = {
  id: 'dependencies',
  label: 'Dependencies',
  icon: Waypoints,
  order: 20,
  isAvailable: hasDependencies,
  Component: DependenciesView,
  canvas: true,
  help: DEPENDENCIES_HELP,
};

export default dependencies;
