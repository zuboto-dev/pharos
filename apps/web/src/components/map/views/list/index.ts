import { ListTree } from 'lucide-react';
import { TaskMarksInfo } from '../../../TaskList';
import type { MapViewDef } from '../../types';
import { ListView } from './ListView';

/** Today's task list, as a view: always there (the page falls back to it). */
const list: MapViewDef = {
  id: 'list',
  label: 'List',
  icon: ListTree,
  order: 90,
  isAvailable: () => true,
  Component: ListView,
  canvas: false,
  Info: TaskMarksInfo,
};

export default list;
