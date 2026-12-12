import { ChevronDown, FlaskConical } from 'lucide-react';
import type { Project } from '@pharos/schema';
import { LegendGroup, LegendRow } from './MarkLegends';
import { ProjectIcon } from './ProjectIcon';

export const SAMPLE_WORD = 'Example project, not one of yours';

/** A small flask after the name of an example project; the words are in the tooltip. */
export function SampleMark() {
  return (
    <span
      data-sample-mark
      role="img"
      title={SAMPLE_WORD}
      aria-label={SAMPLE_WORD}
      className="inline-grid shrink-0 place-items-center"
      style={{ color: 'var(--faint)' }}
    >
      <FlaskConical className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}

const ICON_SAMPLE: Pick<Project, 'icon' | 'category' | 'accent'> = {
  category: 'Operations',
  accent: 'amber',
};

/** What the project icon, the group header and the example mark mean. Projects have no colour. */
export function ProjectMarksLegend() {
  return (
    <LegendGroup title="Project marks">
      <LegendRow
        mark={<ProjectIcon project={ICON_SAMPLE} size="md" />}
        word="Icon: chosen for the project, or set by its category when none is chosen"
        markWidth={28}
      />
      <LegendRow
        mark={
          <span
            className="inline-flex items-center gap-1 text-small font-semibold"
            style={{ color: 'var(--mute)' }}
          >
            <ChevronDown className="h-3 w-3" aria-hidden="true" />
            <span className="tabular font-normal" style={{ color: 'var(--faint)' }}>
              3
            </span>
          </span>
        }
        word="Group: the category; the number counts its projects. Sub-projects sit under their parent"
        markWidth={28}
      />
      <LegendRow mark={<SampleMark />} word={SAMPLE_WORD} markWidth={28} />
    </LegendGroup>
  );
}
