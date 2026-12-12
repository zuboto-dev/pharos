import { Bot, User, UserRound } from 'lucide-react';
import type { SVGProps } from 'react';
import { personKind, usePicture, type PersonKind } from '../lib/people';
import { formatCommentAuthor } from '../lib/theme';

/** Each agent's own small drawing (simple shapes of our own, not the makers' logos). */
function SparkIcon(props: SVGProps<SVGSVGElement>) {
  // Claude: a rounded spark, six arms with round ends
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" {...props}>
      <path d="M12 4v16M5.1 8l13.8 8M5.1 16l13.8-8" />
    </svg>
  );
}
function FourPointStar(props: SVGProps<SVGSVGElement>) {
  // Gemini: a four-point star
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth={1} strokeLinejoin="round" {...props}>
      <path d="M12 2.5 14.2 9.8 21.5 12 14.2 14.2 12 21.5 9.8 14.2 2.5 12 9.8 9.8Z" />
    </svg>
  );
}
function HexKnot(props: SVGProps<SVGSVGElement>) {
  // Codex: a hexagon with a knot of three lines inside
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" {...props}>
      <path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4Z" />
      <path d="M12 7.5v4.5l3.9 2.3M12 12l-3.9 2.3" />
    </svg>
  );
}

/** One colour for everyone: the drawing tells people apart, not a tint. */
const LOOK: Record<PersonKind, { Icon: (p: SVGProps<SVGSVGElement>) => React.ReactElement }> = {
  owner: { Icon: (p) => <UserRound {...p} /> },
  claude: { Icon: SparkIcon },
  gemini: { Icon: FourPointStar },
  codex: { Icon: HexKnot },
  agent: { Icon: (p) => <Bot {...p} /> },
  person: { Icon: (p) => <User {...p} /> },
};

export interface PersonMarkProps {
  /** As stored: "owner", "claude", "Gemini", "Alex Rivera"… */
  name: string;
  /** Set where the name is known to be an agent's (a comment's "for"). */
  agent?: boolean;
  /** Tooltip and accessible name; the shown name by default. */
  label?: string;
  size?: 'sm' | 'md';
  /** Extra data attributes for tests and callers. */
  dataAttrs?: Record<string, string>;
  /** Beside words that already name the person (a menu option): hidden from screen readers. */
  decorative?: boolean;
}

/**
 * One person or agent: their picture when one is set in this browser, else an icon in a plain
 * grey-ruled circle (a person icon for the owner, each agent its own drawing, a bot for any other
 * agent). The name is in the tooltip and the accessible name, never as a letter in the circle.
 */
export function PersonMark({ name, agent, label, size = 'sm', dataAttrs, decorative }: PersonMarkProps) {
  const kind = personKind(name, agent ? 'agent' : undefined);
  const picture = usePicture(name, agent ? 'agent' : undefined);
  const shown = label ?? formatCommentAuthor(name);
  const { Icon } = LOOK[kind];
  const box = size === 'md' ? 'h-6 w-6' : 'h-5 w-5';
  const icon = size === 'md' ? 'h-3.5 w-3.5' : 'h-3 w-3';
  return (
    <span
      role={decorative ? undefined : 'img'}
      title={shown}
      aria-label={decorative ? undefined : shown}
      aria-hidden={decorative ? true : undefined}
      data-person-mark={kind}
      data-person-picture={picture ? '' : undefined}
      {...dataAttrs}
      className={`grid ${box} shrink-0 place-items-center overflow-hidden rounded-full`}
      style={{
        background: picture ? 'var(--surface-2)' : 'var(--card)',
        color: 'var(--ink)',
        boxShadow: 'inset 0 0 0 1px var(--line-strong)',
      }}
    >
      {picture ? (
        <img src={picture} alt="" aria-hidden="true" className="h-full w-full object-cover" />
      ) : (
        <Icon className={icon} aria-hidden="true" />
      )}
    </span>
  );
}
