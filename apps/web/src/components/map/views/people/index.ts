import { Users } from 'lucide-react';
import { hasPeopleOrNotes } from '../../availability';
import type { MapViewDef } from '../../types';
import { PEOPLE_HELP, PeopleView } from './PeopleView';

/** People: you and each agent, what each holds, what you asked of it, the notes waiting between them. */
const people: MapViewDef = {
  id: 'people',
  label: 'People',
  icon: Users,
  order: 40,
  isAvailable: hasPeopleOrNotes,
  Component: PeopleView,
  canvas: true,
  help: PEOPLE_HELP,
};

export default people;
