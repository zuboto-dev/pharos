import { Workflow } from 'lucide-react';
import { isSoftwareProject } from '../../availability';
import type { MapViewDef } from '../../types';
import { WORKFLOW_HELP, WorkflowView } from './WorkflowView';

/** Workflow: the eleven steps software work takes, each with its count and its things. Software projects only. */
const workflow: MapViewDef = {
  id: 'workflow',
  label: 'Workflow',
  icon: Workflow,
  order: 60,
  isAvailable: isSoftwareProject,
  Component: WorkflowView,
  canvas: true,
  help: WORKFLOW_HELP,
};

export default workflow;
