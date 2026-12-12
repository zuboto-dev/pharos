import { Link2 } from 'lucide-react';
import { hasReports } from '../../availability';
import type { MapViewDef } from '../../types';
import { EVIDENCE_HELP, EvidenceView } from './EvidenceView';

/** Evidence: each report with the tasks behind it, the decision it backs and the files it cites. */
const evidence: MapViewDef = {
  id: 'evidence',
  label: 'Evidence',
  icon: Link2,
  order: 30,
  isAvailable: hasReports,
  Component: EvidenceView,
  canvas: true,
  help: EVIDENCE_HELP,
};

export default evidence;
